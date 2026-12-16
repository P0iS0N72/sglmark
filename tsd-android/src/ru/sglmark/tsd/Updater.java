package ru.sglmark.tsd;

import android.app.DownloadManager;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;

/**
 * Обновление приложения: APK скачивает системный загрузчик Android
 * (DownloadManager — с уведомлением, переживает плохой Wi-Fi), по окончании
 * открывается установка. Ход загрузки — в страницу: tsdUpd(состояние, %),
 * состояния run · install · fail · browser.
 * Не вышло с загрузчиком — адрес APK открывается в браузере.
 *
 * Файл сохраняется в общую папку «Загрузки» (Download) как
 * SglMark-TSD-<версия>.apk — его видно в файловом менеджере. На Android 9 и
 * ниже для этого спрашивается разрешение на запись в память; не дали —
 * загрузка идёт в служебную папку загрузчика, как раньше. После обновления
 * скачанный файл удаляется при первом запуске новой версии (cleanup).
 */
class Updater implements Runnable {
    static final String APK = "application/vnd.android.package-archive";
    static final String WRITE = "android.permission.WRITE_EXTERNAL_STORAGE";
    static final int PERM_CODE = 8;
    private final MainActivity act;
    private DownloadManager dm;
    private long id = -1;
    private String url = "";
    private Thread poller;

    Updater(MainActivity act) { this.act = act; }

    synchronized void start(String apkUrl) {
        url = apkUrl == null ? "" : apkUrl;
        // Android 9 и ниже: запись в «Загрузки» — с разрешения пользователя.
        if (sdk() < 29) {
            boolean granted;
            try { granted = act.checkSelfPermission(WRITE) == 0; } catch (RuntimeException e) { granted = false; }
            if (!granted) {
                report("run", 0);
                try { act.requestPermissions(new String[]{WRITE}, PERM_CODE); return; }
                catch (RuntimeException e) { download(false); return; }
            }
        }
        download(true);
    }

    /** Ответ на запрос разрешения (MainActivity.onRequestPermissionsResult). */
    synchronized void permissionResult(boolean granted) { download(granted); }

    private static int sdk() {
        try { return Class.forName("android.os.Build$VERSION").getField("SDK_INT").getInt(null); }
        catch (Exception e) { return 0; }
    }

    /** Имя файла в «Загрузках»: SglMark-TSD-<версия из адреса ?v=…>.apk */
    private String fileName() {
        int i = url.indexOf("v=");
        String v = i >= 0 ? url.substring(i + 2).replaceAll("[^0-9A-Za-z._-].*$", "") : "";
        return "SglMark-TSD" + (v.isEmpty() ? "" : "-" + v) + ".apk";
    }

    private void download(boolean toDownloads) {
        try {
            Object o = act.getSystemService("download");
            if (!(o instanceof DownloadManager)) { browser(); return; }
            dm = (DownloadManager) o;
            if (id >= 0) { try { dm.remove(id); } catch (RuntimeException e) { /* уже нет */ } }
            DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url));
            r.setMimeType(APK);
            r.setTitle("SglMark — обновление");
            r.setDescription("Загрузка новой версии приложения");
            r.setNotificationVisibility(1);           // видно в шторке и после загрузки
            if (toDownloads) {
                try { r.setDestinationInExternalPublicDir("Download", fileName()); }
                catch (RuntimeException e) { /* папка недоступна — служебная папка загрузчика */ }
            }
            id = dm.enqueue(r);
            report("run", 0);
            if (poller == null || !poller.isAlive()) { poller = new Thread(this, "sgl-update"); poller.start(); }
        } catch (RuntimeException e) {
            browser();
        }
    }

    /**
     * Скачанные APK после обновления не нужны: при запуске удаляются загрузки
     * обновлений, версия которых не новее установленной (то есть уже
     * установлены), и неудачные загрузки. Загрузчик удаляет и сам файл из
     * «Загрузок». Ещё не установленная более новая версия остаётся.
     */
    void cleanup() {
        try {
            Object o = act.getSystemService("download");
            if (!(o instanceof DownloadManager)) return;
            DownloadManager m = (DownloadManager) o;
            Cursor c = m.query(new DownloadManager.Query());   // только загрузки этого приложения
            if (c == null) return;
            long[] drop = new long[0];
            try {
                int iId = c.getColumnIndex("_id"), iUri = c.getColumnIndex("uri"), iSt = c.getColumnIndex("status");
                while (c.moveToNext()) {
                    String u = c.getString(iUri);
                    if (u == null || u.indexOf(".apk") < 0) continue;
                    int st = c.getInt(iSt);
                    if (st == 16 || (st == 8 && cmp(verOf(u), MainActivity.VERSION) <= 0)) {
                        long[] n = new long[drop.length + 1];
                        System.arraycopy(drop, 0, n, 0, drop.length);
                        n[drop.length] = c.getLong(iId);
                        drop = n;
                    }
                }
            } finally {
                try { c.close(); } catch (RuntimeException e) { /* пусто */ }
            }
            if (drop.length > 0) m.remove(drop);
        } catch (RuntimeException e) {
            // уборка — не главное: не вышло, приложение работает дальше
        }
    }

    /** Версия из адреса APK (?v=1.11.13); нет — пустая строка. */
    private static String verOf(String u) {
        int i = u.indexOf("v=");
        return i >= 0 ? u.substring(i + 2).replaceAll("[^0-9.].*$", "") : "";
    }

    /** Сравнение версий по числам: 1.11.10 новее 1.11.9. */
    private static int cmp(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length ? num(x[i]) : 0, q = i < y.length ? num(y[i]) : 0;
            if (p != q) return p < q ? -1 : 1;
        }
        return 0;
    }

    private static int num(String s) {
        try { return Integer.parseInt(s); } catch (NumberFormatException e) { return 0; }
    }

    /** Повторно открыть установку уже скачанного файла (пользователь закрыл окно). */
    synchronized void install() {
        if (dm == null || id < 0) { report("fail", 0); return; }
        try {
            Uri u = dm.getUriForDownloadedFile(id);
            if (u == null) { report("fail", 0); return; }
            Intent i = new Intent("android.intent.action.VIEW");
            i.setDataAndType(u, APK);
            i.addFlags(0x10000000 | 1);                // NEW_TASK | GRANT_READ_URI_PERMISSION
            act.startActivity(i);
            report("install", 100);
        } catch (RuntimeException e) {
            browser();
        }
    }

    /** Опрос загрузчика раз в 0,4 с: процент, готово, ошибка. */
    @Override
    public void run() {
        while (true) {
            try { Thread.sleep(400); } catch (InterruptedException e) { return; }
            int status;
            long done, total;
            synchronized (this) {
                if (dm == null || id < 0) return;
                Cursor c = null;
                try {
                    DownloadManager.Query q = new DownloadManager.Query();
                    q.setFilterById(id);
                    c = dm.query(q);
                    if (c == null || !c.moveToFirst()) { report("fail", 0); return; }
                    status = c.getInt(c.getColumnIndex("status"));
                    done = c.getLong(c.getColumnIndex("bytes_so_far"));
                    total = c.getLong(c.getColumnIndex("total_size"));
                } catch (RuntimeException e) {
                    report("fail", 0);
                    return;
                } finally {
                    if (c != null) { try { c.close(); } catch (RuntimeException e) { /* пусто */ } }
                }
            }
            if (status == 8) { install(); return; }                 // STATUS_SUCCESSFUL
            if (status == 16) { report("fail", 0); return; }        // STATUS_FAILED
            report("run", total > 0 ? (int) Math.min(99, done * 100 / total) : 0);
        }
    }

    private void browser() {
        try {
            Intent i = new Intent("android.intent.action.VIEW", Uri.parse(url));
            i.addFlags(0x10000000);
            act.startActivity(i);
            report("browser", 0);
        } catch (RuntimeException e) {
            report("fail", 0);
        }
    }

    private void report(String state, int pct) {
        act.runOnUiThread(new JsCall(act, "window.tsdUpd&&tsdUpd('" + state + "'," + pct + ")"));
    }
}
