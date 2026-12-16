package ru.sglmark.tsd;

/** Вызов JavaScript страницы из другого потока (через runOnUiThread). */
class JsCall implements Runnable {
    private final MainActivity act;
    private final String code;

    JsCall(MainActivity act, String code) { this.act = act; this.code = code; }

    @Override
    public void run() { if (act.web != null) act.web.evaluateJavascript(code, null); }
}
