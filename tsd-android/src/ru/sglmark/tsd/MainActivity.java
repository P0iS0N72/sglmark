package ru.sglmark.tsd;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.nio.charset.StandardCharsets;

/**
 * Клиент ТСД SglMark: экран — веб-страница из assets/www (работает без сети),
 * сканер Urovo DT40/DT50 — через рассылку (режим вывода «Intent/Broadcast»)
 * или как клавиатура. Хранение и синхронизация — в самой странице (tsd.js).
 */
public class MainActivity extends Activity {
    static final String VERSION = "1.11.28";
    /* Внутренние классы не используются: старый d8 сборки не понимает
       атрибут MethodParameters, который javac пишет для их конструкторов. */
    /* Действия рассылки сканера: Urovo (новые и старые прошивки) и общий вариант. */
    static final String[] SCAN_ACTIONS = {
        "android.intent.ACTION_DECODE_DATA", "urovo.rcv.message", "scan.rcv.message"
    };

    static final String CAMERA = "android.permission.CAMERA";
    WebView web;
    PermissionRequest camPending;              // запрос камеры от страницы, ждёт разрешения Android
    Sound sound;
    Updater updater;
    Speaker speaker;
    Draft draft;
    BroadcastReceiver scanReceiver;
    boolean receiverOn;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        requestWindowFeature(1);                         // без заголовка
        getWindow().addFlags(128);                       // экран не гаснет во время работы
        getWindow().setStatusBarColor(0xff0f172a);
        WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);                    // отчёты хранятся в localStorage
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);     // запросы к серверу из file://
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);                              // крупный системный шрифт не ломает вёрстку
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new Chrome(this));       // камера (обычный телефон без сканера)
        updater = new Updater(this);
        updater.cleanup();                              // скачанный APK уже установленной версии — удалить
        speaker = new Speaker(this);
        draft = new Draft(this);
        web.addJavascriptInterface(new Bridge(this), "SglTsd");
        setContentView(web);
        web.loadUrl("file:///android_asset/www/index.html");
        sound = new Sound(this);
        setVolumeControlStream(3);                       // кнопки громкости — громкость сигналов
        scanReceiver = new ScanReceiver(this);
    }

    /** Код из рассылки сканера: байты (сохраняют разделитель GS) или строка. */
    static String readScan(Intent i) {
        byte[] b = i.getByteArrayExtra("barcode");
        if (b == null) b = i.getByteArrayExtra("barocode");      // старые прошивки Urovo
        if (b != null && b.length > 0) {
            int len = i.getIntExtra("length", b.length);
            if (len <= 0 || len > b.length) len = b.length;
            return new String(b, 0, len, StandardCharsets.ISO_8859_1);
        }
        String s = i.getStringExtra("barcode_string");
        if (s == null) s = i.getStringExtra("scannerdata");
        if (s == null) s = i.getStringExtra("data");
        return s;
    }

    void deliver(String code) {
        if (code == null || code.length() == 0 || web == null) return;
        web.evaluateJavascript("window.tsdScan&&tsdScan(" + js(code) + ",'hw')", null);
    }

    /** Строка как литерал JavaScript (управляющие символы — \\uXXXX). */
    static String js(String v) {
        StringBuilder sb = new StringBuilder("\"");
        for (int k = 0; k < v.length(); k++) {
            char ch = v.charAt(k);
            if (ch == '"' || ch == '\\') sb.append('\\').append(ch);
            else if (ch < 0x20 || ch == 0x2028 || ch == 0x2029) {
                String h = Integer.toHexString(ch);
                sb.append("\\u");
                for (int p = h.length(); p < 4; p++) sb.append('0');
                sb.append(h);
            } else sb.append(ch);
        }
        return sb.append('"').toString();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (!receiverOn) {
            IntentFilter f = new IntentFilter();
            for (String a : SCAN_ACTIONS) f.addAction(a);
            registerReceiver(scanReceiver, f);
            receiverOn = true;
        }
        sound.raise();
        if (web != null) web.evaluateJavascript("window.tsdResume&&tsdResume()", null);
    }

    @Override
    protected void onPause() {
        if (receiverOn) {
            try { unregisterReceiver(scanReceiver); } catch (RuntimeException e) { /* уже снят */ }
            receiverOn = false;
        }
        sound.restore();
        if (web != null) web.evaluateJavascript("window.tsdPause&&tsdPause()", null);
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        sound.release();
        speaker.release();
        super.onDestroy();
    }

    /** Страница просит камеру: есть разрешение Android — даём, нет — спрашиваем пользователя. */
    void onCamRequest(PermissionRequest r) {
        if (checkSelfPermission(CAMERA) == 0) { r.grant(r.getResources()); return; }
        if (camPending != null) { try { camPending.deny(); } catch (RuntimeException e) { /* уже закрыт */ } }
        camPending = r;
        requestPermissions(new String[]{CAMERA}, 7);
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code == Updater.PERM_CODE) {           // запись обновления в «Загрузки»
            updater.permissionResult(res != null && res.length > 0 && res[0] == 0);
            return;
        }
        if (code != 7 || camPending == null) return;
        PermissionRequest r = camPending;
        camPending = null;
        try {
            if (res != null && res.length > 0 && res[0] == 0) r.grant(r.getResources()); else r.deny();
        } catch (RuntimeException e) { /* страница уже ушла */ }
    }

    /** «Назад» решает страница: закрыть окно/экран; на главном — выйти. */
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.tsdBack&&tsdBack())?'1':'0'", new BackCallback(this));
    }
}
