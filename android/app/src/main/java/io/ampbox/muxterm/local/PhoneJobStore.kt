package io.ampbox.muxterm.local

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject
import java.time.Instant
import java.util.UUID

/** Commit a matching fact and its deduplication marker in the same transaction. */
class PhoneJobStore(context: Context): SQLiteOpenHelper(context, "phone-job-events.db", null, 1) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL)")
        db.execSQL("CREATE TABLE notifications (key TEXT PRIMARY KEY, first_at INTEGER NOT NULL, baseline INTEGER NOT NULL, message_at INTEGER NOT NULL)")
        db.execSQL("CREATE TABLE deliveries (subscription TEXT NOT NULL, notification TEXT NOT NULL, PRIMARY KEY(subscription,notification))")
        db.execSQL("CREATE TABLE places (subscription TEXT PRIMARY KEY, inside INTEGER NOT NULL)")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit
    private fun transaction(action: (SQLiteDatabase)->Unit) {
        val db=writableDatabase
        db.beginTransaction()
        try {action(db);db.setTransactionSuccessful()} finally {db.endTransaction()}
    }
    fun baseline(keys: List<Pair<String,Long>>, at: Long) = transaction { db ->
        // Listener reconnection observes a baseline, never a history replay.
        val active=keys.map{it.first}.toSet()
        val old=mutableListOf<String>()
        db.rawQuery("SELECT key FROM notifications",null).use {while(it.moveToNext())old.add(it.getString(0))}
        old.filter{it !in active}.forEach{removeNotification(db,it)}
        keys.forEach{(key,messageAt)->db.execSQL("INSERT OR REPLACE INTO notifications(key,first_at,baseline,message_at) VALUES(?,?,1,?)",arrayOf(key,at,messageAt))}
    }
    private fun removeNotification(db: SQLiteDatabase,key: String) {
        db.delete("deliveries","notification=?",arrayOf(key));db.delete("notifications","key=?",arrayOf(key))
    }
    fun removed(key: String) = transaction {removeNotification(it,key)}
    fun notification(key: String, firstAt: Long, messageAt: Long, data: JSONObject, subscriptions: List<JSONObject>) = transaction { db ->
        db.execSQL("INSERT OR IGNORE INTO notifications(key,first_at,baseline,message_at) VALUES(?,?,0,?)",arrayOf(key,firstAt,messageAt))
        var eligible=false;var received=firstAt
        var previousMessage=0L
        db.rawQuery("SELECT first_at,baseline,message_at FROM notifications WHERE key=?",arrayOf(key)).use {
            if(it.moveToFirst()){received=it.getLong(0);eligible=it.getInt(1)==0;previousMessage=it.getLong(2)}
        }
        // Messaging apps reuse a notification key for distinct new messages.
        // Timestamp advances create new occurrences; edits/progress do not.
        if(messageAt>previousMessage) {
            db.execSQL("UPDATE notifications SET first_at=?,baseline=0,message_at=? WHERE key=?",arrayOf(firstAt,messageAt,key))
            db.delete("deliveries","notification=?",arrayOf(key));received=firstAt;eligible=true
        }
        if(!eligible)return@transaction
        subscriptions.forEach { entry ->
            val trigger=entry.getJSONObject("trigger");val subscription=trigger.getString("id")
            if(received<Instant.parse(trigger.getString("since")).toEpochMilli())return@forEach
            val seen=db.rawQuery("SELECT 1 FROM deliveries WHERE subscription=? AND notification=?",arrayOf(subscription,key)).use{it.moveToFirst()}
            if(seen)return@forEach
            enqueue(db,entry,"notification.received",data)
            db.execSQL("INSERT INTO deliveries(subscription,notification) VALUES(?,?)",arrayOf(subscription,key))
        }
    }
    fun placeState(subscription: String): Boolean? = readableDatabase.rawQuery("SELECT inside FROM places WHERE subscription=?",arrayOf(subscription)).use {
        if(it.moveToFirst())it.getInt(0)!=0 else null
    }
    fun seedPlace(subscription: String,inside: Boolean) {
        writableDatabase.execSQL("INSERT OR IGNORE INTO places(subscription,inside) VALUES(?,?)",arrayOf(subscription,if(inside)1 else 0))
    }
    fun boundary(entry: JSONObject,inside: Boolean) = transaction { db ->
        val trigger=entry.getJSONObject("trigger");val subscription=trigger.getString("id")
        val previous=db.rawQuery("SELECT inside FROM places WHERE subscription=?",arrayOf(subscription)).use{if(it.moveToFirst())it.getInt(0)!=0 else null}
        db.execSQL("INSERT OR REPLACE INTO places(subscription,inside) VALUES(?,?)",arrayOf(subscription,if(inside)1 else 0))
        if(previous==null||previous==inside)return@transaction
        val transition=if(inside)"enter" else "exit"
        val selected=trigger.getJSONObject("location").getJSONArray("transitions")
        if((0 until selected.length()).any{selected.getString(it)==transition})enqueue(db,entry,"location.$transition",null)
    }
    private fun enqueue(db: SQLiteDatabase,entry: JSONObject,type: String,notification: JSONObject?) {
        val count=db.rawQuery("SELECT COUNT(*) FROM events",null).use{it.moveToFirst();it.getInt(0)}
        check(count<2000){"Phone event queue full"}
        val id=UUID.randomUUID().toString()
        val body=JSONObject().put("id",id).put("jobId",entry.getString("jobId"))
            .put("subscriptionId",entry.getJSONObject("trigger").getString("id"))
            .put("type",type).put("at",Instant.now().toString())
        if(notification!=null)body.put("notification",notification)
        db.insertOrThrow("events",null,ContentValues().apply{put("id",id);put("body",body.toString())})
    }
    fun first(): Pair<String,String>? = readableDatabase.rawQuery("SELECT id,body FROM events ORDER BY sequence LIMIT 1",null).use {
        if(it.moveToFirst())Pair(it.getString(0),it.getString(1)) else null
    }
    fun acknowledged(id: String) {writableDatabase.delete("events","id=?",arrayOf(id))}
    fun pending(): Int = readableDatabase.rawQuery("SELECT COUNT(*) FROM events",null).use{it.moveToFirst();it.getInt(0)}
    fun prune(active: Set<String>) = transaction {db->
        listOf(Pair("deliveries","subscription"),Pair("places","subscription")).forEach{(table,column)->
            val old=mutableSetOf<String>()
            db.rawQuery("SELECT DISTINCT $column FROM $table",null).use{while(it.moveToNext())old.add(it.getString(0))}
            old.filter{it !in active}.forEach{db.delete(table,"$column=?",arrayOf(it))}
        }
    }
}
