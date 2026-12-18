package org.qproof.app;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * Q-Proof for Android: a thin wrapper around the same web app build as the iPhone web app.
 * The app's files ship inside the APK and are served from a private https origin, so the
 * page is a secure context (Web Crypto, IndexedDB) and nothing is downloaded at run time.
 * The page may still reach the chain and timestamp servers its own CSP allows; it cannot
 * navigate away. Files are opened and saved only through Android's own file pickers, where
 * the person chooses the file: one call (saveFile) lets the page offer a receipts file.
 */
public class Main extends Activity {
  static final String HOST = "appassets.androidplatform.net";
  static final String ORIGIN = "https://" + HOST + "/";
  static final int PICK = 1, SAVE = 2;
  WebView web;
  ValueCallback<Uri[]> picking;   // the page's file input, waiting for the person's choice
  String saving;                  // the text of a receipts file waiting for a place to go
  String savingId;                // the page's name for that save, returned with the result

  static boolean local(Uri u) { return u != null && "https".equals(u.getScheme()) && HOST.equals(u.getHost()); }

  /** The one call the page can make: offer a file to save. The person picks the place, or cancels. */
  class Files {
    @JavascriptInterface public void saveFile(final String id, final String name, final String text) {
      runOnUiThread(new Runnable() { public void run() {
        if (id == null || !id.matches("[0-9a-f]{16,64}")) return;
        if (saving != null || text == null || text.length() > (8 << 20)) { saved(id, false); return; }   // one save at a time
        saving = text; savingId = id;
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("application/octet-stream");
        i.putExtra(Intent.EXTRA_TITLE, name == null ? "qproof-receipts.qproof" : name.replaceAll("[^A-Za-z0-9._-]", ""));
        try { startActivityForResult(i, SAVE); } catch (Exception e) { saving = null; savingId = null; saved(id, false); }
      } });
    }
  }

  /** Tells the page how its save went, by the name it gave (hex only, so nothing else can be written into the call). */
  void saved(String id, boolean ok) {
    if (web != null && id != null && id.matches("[0-9a-f]{16,64}"))
      web.evaluateJavascript("window.qproofSaved&&window.qproofSaved('" + id + "'," + ok + ")", null);
  }

  @Override protected void onActivityResult(int req, int res, Intent data) {
    Uri uri = res == RESULT_OK && data != null ? data.getData() : null;
    if (req == PICK) {
      if (picking != null) picking.onReceiveValue(uri == null ? null : new Uri[] { uri });
      picking = null;
    } else if (req == SAVE) {
      boolean ok = false;
      if (uri != null && saving != null) {
        try (OutputStream o = getContentResolver().openOutputStream(uri, "wt")) {
          if (o != null) { o.write(saving.getBytes(StandardCharsets.UTF_8)); ok = true; }
        } catch (Exception e) { ok = false; }
      }
      String id = savingId;
      saving = null; savingId = null;
      saved(id, ok);
    } else super.onActivityResult(req, res, data);
  }

  @Override protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    // no screenshots or recent-apps preview: the key words may be on screen
    getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
    // test builds only (built with TEST=1): lets a tester see the page's console through chrome://inspect
    if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
    web = new WebView(this);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setDatabaseEnabled(true);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setAllowFileAccessFromFileURLs(false);
    s.setAllowUniversalAccessFromFileURLs(false);
    s.setGeolocationEnabled(false);
    s.setSaveFormData(false);
    s.setSupportMultipleWindows(false);
    s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    final AssetManager assets = getAssets();
    web.setWebViewClient(new WebViewClient() {
      // (API 24+; the app needs 26, so this is the one called; no @Override because it compiles against API 23)
      public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
        return !local(r.getUrl()); // stay on the app's own pages
      }
      @Override public boolean shouldOverrideUrlLoading(WebView v, String url) {
        return !local(Uri.parse(url));
      }
      @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
        Uri u = r.getUrl();
        if (!local(u)) return null; // the CSP decides
        String path = u.getPath() == null ? "" : u.getPath().replaceFirst("^/", "");
        if (path.isEmpty()) path = "index.html";
        if (path.contains("..")) return notFound();
        try {
          InputStream in = assets.open("web/" + path);
          Map<String, String> h = new HashMap<>();
          h.put("Cache-Control", "no-store");
          h.put("X-Content-Type-Options", "nosniff");
          return new WebResourceResponse(mime(path), mime(path).startsWith("text") || path.endsWith(".js") || path.endsWith(".json") ? "utf-8" : null, 200, "OK", h, in);
        } catch (IOException e) { return notFound(); }
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
        if (picking != null) picking.onReceiveValue(null);
        picking = cb;
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        try { startActivityForResult(i, PICK); } catch (Exception e) { picking = null; cb.onReceiveValue(null); }
        return true;
      }
    });
    web.addJavascriptInterface(new Files(), "QProofAndroid");
    setContentView(web);
    if (saved == null) web.loadUrl(ORIGIN + "index.html"); else web.restoreState(saved);
  }

  static WebResourceResponse notFound() {
    return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<String, String>(), null);
  }

  static String mime(String p) {
    if (p.endsWith(".html")) return "text/html";
    if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
    if (p.endsWith(".css")) return "text/css";
    if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
    if (p.endsWith(".png")) return "image/png";
    if (p.endsWith(".svg")) return "image/svg+xml";
    if (p.endsWith(".wasm")) return "application/wasm";
    return "application/octet-stream";
  }

  @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }
  @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }
  @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
}
