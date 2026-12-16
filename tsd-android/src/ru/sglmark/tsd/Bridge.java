package ru.sglmark.tsd;

import android.os.Build;
import android.os.Vibrator;
import android.webkit.JavascriptInterface;

/**
 * Мост для страницы (window.SglTsd):
 *   play('1760:60,2637:90')   — звук по описанию (см. Sound);
 *   buzz('0,200,100,200')      — вибрация по шаблону «пауза,работа,…» в мс;
 *   setLoud(true|false)        — громкость сигналов на максимум, пока приложение открыто;
 *   version()                  — версия приложения;
 *   model()                    — производитель, модель, версия Android;
 *   update(url) / installUpdate() — скачать новую версию и открыть установку (Updater);
 *   hasScanner()               — встроенный сканер (Urovo); иначе обычный телефон — сканируем камерой;
 *   speak(text) / ttsState() / ttsReset() — голосовой счётчик (Speaker);
 *   draftSave(json) / draftAdd(line) / draftLoad() / draftClear() — копия незавершённого отчёта в файле (Draft).
 */
class Bridge {
    private final MainActivity act;

    Bridge(MainActivity act) { this.act = act; }

    @JavascriptInterface
    public void play(String spec) { if (act.sound != null) act.sound.play(spec); }

    @JavascriptInterface
    public void buzz(String pattern) {
        try {
            String[] p = pattern.split(",");
            long[] ms = new long[Math.min(p.length, 20)];
            for (int i = 0; i < ms.length; i++) ms[i] = Math.max(0, Math.min(2000, Long.parseLong(p[i].trim())));
            Object v = act.getSystemService("vibrator");
            if (v instanceof Vibrator) ((Vibrator) v).vibrate(ms, -1);
        } catch (RuntimeException e) { /* нет вибромотора или неверный шаблон */ }
    }

    @JavascriptInterface
    public void vibrate(int ms) { buzz("0," + ms); }

    @JavascriptInterface
    public void setLoud(boolean on) { if (act.sound != null) act.sound.setLoud(on); }

    @JavascriptInterface
    public String version() { return MainActivity.VERSION; }

    @JavascriptInterface
    public String model() {
        String rel = "";
        try { rel = String.valueOf(Class.forName("android.os.Build$VERSION").getField("RELEASE").get(null)); }
        catch (Exception e) { /* нет поля */ }
        catch (LinkageError e) { /* нет класса */ }
        String m = (Build.MANUFACTURER == null ? "" : Build.MANUFACTURER) + " " + (Build.MODEL == null ? "" : Build.MODEL);
        return (m.trim() + (rel.length() > 0 && !"null".equals(rel) ? " · Android " + rel : "")).trim();
    }

    @JavascriptInterface
    public void update(String url) { act.updater.start(url); }

    @JavascriptInterface
    public void installUpdate() { act.updater.install(); }

    /** Есть встроенный сканер: служба сканера Urovo или производитель ТСД. */
    @JavascriptInterface
    public boolean hasScanner() {
        try { Class.forName("android.device.ScanManager"); return true; } catch (ClassNotFoundException e) { /* не Urovo */ }
        catch (RuntimeException e) { /* нет доступа */ }
        catch (LinkageError e) { /* нет доступа */ }
        String s = (Build.MANUFACTURER + " " + Build.BRAND + " " + Build.MODEL).toLowerCase();
        String[] tsd = {"urovo", "ubx", "dt40", "dt50", "zebra", "honeywell", "datalogic", "newland", "chainway",
                        "mindeo", "point mobile", "pointmobile", "cipherlab", "unitech", "idata", "seuic", "atol", "mertech"};
        for (String k : tsd) if (s.contains(k)) return true;
        return false;
    }

    @JavascriptInterface
    public void speak(String text) { act.speaker.say(text); }

    @JavascriptInterface
    public String ttsState() { return act.speaker.state(); }

    @JavascriptInterface
    public void ttsReset() { act.speaker.reset(); }

    @JavascriptInterface
    public boolean draftSave(String json) { return act.draft.save(json); }

    @JavascriptInterface
    public boolean draftAdd(String line) { return act.draft.add(line); }

    @JavascriptInterface
    public String draftLoad() { return act.draft.load(); }

    @JavascriptInterface
    public void draftClear() { act.draft.clear(); }
}
