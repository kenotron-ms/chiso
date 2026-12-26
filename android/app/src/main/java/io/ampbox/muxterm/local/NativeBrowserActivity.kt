package io.ampbox.muxterm.local

import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle
import android.text.InputType
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.*

class NativeBrowserActivity : Activity() {
    private lateinit var browser: NativeBrowser
    private lateinit var content: FrameLayout
    private lateinit var address: EditText
    private lateinit var tabs: Button
    private lateinit var progress: TextView
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if(android.os.Build.VERSION.SDK_INT<28){setContentView(TextView(this).apply{text="Android 9 or newer"});return}
        NativeBrowserProcess.initialize()
        browser=NativeBrowser.obtain(this)
        val root=LinearLayout(this).apply { orientation=LinearLayout.VERTICAL;fitsSystemWindows=true }
        fun dp(value:Int)=(value*resources.displayMetrics.density).toInt()
        val toolbar=LinearLayout(this)
        fun button(label:String,action:()->Unit)=Button(this).apply { text=when(label){"Back"->"‹";"Go"->"→";"Tabs"->"▣";else->label};contentDescription=label;textSize=20f;minWidth=0;minimumWidth=0;setPadding(0,0,0,0);setOnClickListener{action()};toolbar.addView(this,LinearLayout.LayoutParams(dp(48),dp(48))) }
        button("Back"){browser.active()?.view?.goBack()}
        address=EditText(this).apply { setSingleLine();hint="Address";contentDescription="Address";inputType=InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI;imeOptions=EditorInfo.IME_ACTION_GO;setOnEditorActionListener{_,action,_->if(action==EditorInfo.IME_ACTION_GO){openAddress();true}else false} }
        toolbar.addView(address,LinearLayout.LayoutParams(0,dp(48),1f))
        button("Go"){openAddress()}
        tabs=button("Tabs"){showTabs()}
        root.addView(toolbar)
        val actions=LinearLayout(this)
        fun action(label:String,run:()->Unit){actions.addView(Button(this).apply{text=label;setOnClickListener{run()}},LinearLayout.LayoutParams(0,dp(48),1f))}
        action("Chiso"){finish()};action("Forward"){browser.active()?.view?.goForward()};action("Reload"){browser.active()?.view?.reload()};action("New tab"){showNewTab()}
        root.addView(actions)
        progress=TextView(this);root.addView(progress)
        content=FrameLayout(this);root.addView(content,LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,0,1f));setContentView(root)
        browser.changed={render()};browser.attach(this);render()
    }
    private fun render(){val tab=browser.active();if(tab!=null&&tab.view.parent!==content){content.removeAllViews();(tab.view.parent as? ViewGroup)?.removeView(tab.view);content.addView(tab.view,FrameLayout.LayoutParams(-1,-1))};if(!address.hasFocus())address.setText(tab?.view?.url?.takeUnless{it=="about:blank"}?:"");tabs.text="${browser.all().size}";tabs.contentDescription="Tabs (${browser.all().size})";progress.text=tab?.view?.title?:""}
    private fun openAddress(){val value=address.text.toString().trim();val url=if(value.contains("://"))value else "https://$value";runCatching{browser.active()?.let{browser.navigate(it,url)};address.clearFocus()}.onFailure{Toast.makeText(this,"Use a web address",Toast.LENGTH_SHORT).show()}}
    private fun showTabs(){val all=browser.all();AlertDialog.Builder(this).setTitle("Tabs").setItems(all.map{it.view.title?.takeIf{title->title.isNotEmpty()}?:"New tab"}.toTypedArray()){_,index->browser.select(all[index].id)}.setNeutralButton("Close tab"){_,_->browser.active()?.let{browser.closeTab(it.id)}}.setNegativeButton("Cancel",null).show()}
    private fun showNewTab(){val input=EditText(this).apply{hint="Address";setSingleLine()};AlertDialog.Builder(this).setTitle("New tab").setView(input).setPositiveButton("Open"){_,_->val url=input.text.toString().trim().let{if(it.isEmpty())"about:blank" else if(it.contains("://"))it else "https://$it"};runCatching{browser.openTab(url)}.onFailure{Toast.makeText(this,"Use a web address",Toast.LENGTH_SHORT).show()}}.setNegativeButton("Cancel",null).show()}
    @Deprecated("Deprecated in Android") override fun onBackPressed(){if(!::browser.isInitialized){finish();return};val view=browser.active()?.view;if(view?.canGoBack()==true)view.goBack() else finish()}
    override fun onDestroy(){if(::browser.isInitialized)browser.detach(this);super.onDestroy()}
}
