package io.ampbox.muxterm

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Rect
import android.view.ActionMode
import android.view.Gravity
import android.view.Menu
import android.view.MenuItem
import android.webkit.WebView
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.Toast
import org.json.JSONObject

/** Native copy actions for xterm's canvas, which has no Android text selection. */
class TerminalSelection(
    private val activity: Activity,
    private val webView: WebView,
    private val openLink: (String) -> Boolean,
) {
    private var actionMode: ActionMode? = null
    private var dialog: AlertDialog? = null

    fun show(payload: String) {
        if (payload.length > 1_000_000) return
        val data = runCatching { JSONObject(payload) }.getOrNull() ?: return
        val text = data.optString("text")
        if (text.isEmpty() || text.length > 500_000) return
        val start = data.optInt("start").coerceIn(0, text.length)
        val end = data.optInt("end").coerceIn(start, text.length)
        if (start == end) return
        val url = data.optString("url")
        val x = data.optDouble("x", .5).takeIf { it.isFinite() }?.coerceIn(0.0, 1.0) ?: .5
        val y = data.optDouble("y", .5).takeIf { it.isFinite() }?.coerceIn(0.0, 1.0) ?: .5
        dismiss()
        actionMode = webView.startActionMode(object : ActionMode.Callback2() {
            override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
                menu.add(Menu.NONE, android.R.id.copy, 0, android.R.string.copy).setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
                menu.add(Menu.NONE, Menu.FIRST, 1, R.string.terminal_select_text).setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
                if (url.isNotEmpty()) menu.add(Menu.NONE, Menu.FIRST + 1, 2, R.string.terminal_open_link).setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM)
                return true
            }

            override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = false

            override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
                when (item.itemId) {
                    android.R.id.copy -> copy(text.substring(start, end))
                    Menu.FIRST -> { mode.finish(); selectText(text, start, end); return true }
                    Menu.FIRST + 1 -> openLink(url)
                    else -> return false
                }
                mode.finish()
                return true
            }

            override fun onDestroyActionMode(mode: ActionMode) {
                if (actionMode === mode) actionMode = null
            }

            override fun onGetContentRect(mode: ActionMode, view: android.view.View, outRect: Rect) {
                val left = (x * webView.width).toInt()
                val top = (y * webView.height).toInt()
                outRect.set(left, top, left + 1, top + 1)
            }
        }, ActionMode.TYPE_FLOATING)
        if (actionMode == null) selectText(text, start, end)
    }

    private fun selectText(text: String, start: Int, end: Int) {
        val field = EditText(activity).apply {
            setText(text)
            keyListener = null
            setTextIsSelectable(true)
            showSoftInputOnFocus = false
            setHorizontallyScrolling(false)
            maxLines = 12
            minLines = 4
            gravity = Gravity.TOP or Gravity.START
            contentDescription = activity.getString(R.string.terminal_text)
        }
        val padding = (20 * activity.resources.displayMetrics.density).toInt()
        val container = FrameLayout(activity).apply {
            setPadding(padding, 0, padding, 0)
            addView(field)
        }
        dialog = AlertDialog.Builder(activity)
            .setTitle(R.string.terminal_text)
            .setView(container)
            .setPositiveButton(android.R.string.copy) { _, _ ->
                val first = minOf(field.selectionStart, field.selectionEnd).coerceAtLeast(0)
                val last = maxOf(field.selectionStart, field.selectionEnd).coerceAtMost(text.length)
                if (last > first) copy(text.substring(first, last))
            }
            .setNegativeButton(android.R.string.cancel, null)
            .create().also { selection ->
                selection.setOnShowListener { field.requestFocus(); field.setSelection(start, end) }
                selection.setOnDismissListener { if (dialog === selection) dialog = null }
                selection.show()
            }
    }

    private fun copy(text: String) {
        activity.getSystemService(ClipboardManager::class.java)
            .setPrimaryClip(ClipData.newPlainText(activity.getString(R.string.app_name), text))
        Toast.makeText(activity, R.string.terminal_copied, Toast.LENGTH_SHORT).show()
    }

    fun dismiss() {
        actionMode?.finish()
        actionMode = null
        dialog?.dismiss()
        dialog = null
    }
}
