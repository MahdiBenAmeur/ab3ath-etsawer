package lab.inapp;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** The browser inside other apps (Instagram, TikTok, Telegram), as small as it gets: a WebView that shows one address. */
public class Main extends Activity {
  private WebView web;
  private boolean opens = true; // does this app open other apps when a page asks for it?

  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    web = new WebView(this);
    setContentView(web);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        Uri u = request.getUrl();
        if ("http".equals(u.getScheme()) || "https".equals(u.getScheme())) return false;
        Log.i("inapp", "asked for " + u + (request.isForMainFrame() ? "" : " in a frame"));
        if (opens) {
          try {
            startActivity(Intent.parseUri(u.toString(), Intent.URI_INTENT_SCHEME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return true;
          } catch (Exception e) { Log.e("inapp", String.valueOf(e)); }
        }
        return false; // what a WebView does by itself: an error page
      }
      @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        Log.e("inapp", "the page is gone" + (detail.didCrash() ? ": it crashed" : ": the phone needed its memory"));
        finish();
        return true;
      }
    });
    show(getIntent());
  }

  @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); show(intent); }

  private void show(Intent intent) {
    opens = intent.getBooleanExtra("opens", true);
    if (intent.getDataString() != null) web.loadUrl(intent.getDataString());
  }
}
