package android.webkit;
import android.content.Context;
public class WebView extends android.view.View {
  public WebView(Context c){}
  public WebSettings getSettings(){throw new RuntimeException();}
  public void setWebViewClient(WebViewClient c){}
  public void setWebChromeClient(WebChromeClient c){}
  public void addJavascriptInterface(Object o,String name){}
  public void loadUrl(String url){}
  public void evaluateJavascript(String script, ValueCallback<String> cb){}
  public static void setWebContentsDebuggingEnabled(boolean f){}
}
