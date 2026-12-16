package ru.sglmark.tsd;

import android.media.AudioManager;
import android.media.AudioTrack;

import java.util.HashMap;

/**
 * Сигналы сканирования: звук синтезируется из описания страницы
 * («частота:мс[:форма]» через запятую, частота 0 — пауза; форма a — резкий
 * «зуммер»: пила с перегрузом, звучит громко и жёстко; b — колокольчик:
 * тон с обертонами и плавным затуханием, w — тёплый ровный тон для ошибки,
 * q — звонкая, почти прямоугольная, без формы — синусоида) и проигрывается на полной
 * громкости потока «Музыка». Готовые звуки кэшируются — повтор без задержки.
 * Пока приложение открыто, громкость «Музыки» поднимается до максимума
 * (setLoud), при сворачивании возвращается прежняя.
 */
class Sound {
    static final int RATE = 22050;
    private final MainActivity act;
    private final HashMap<String, AudioTrack> cache = new HashMap<String, AudioTrack>();
    private AudioTrack last;
    private boolean loud = true;
    private int savedVol = -1;

    Sound(MainActivity act) { this.act = act; }

    synchronized void play(String spec) {
        if (spec == null || spec.length() == 0 || spec.length() > 400) return;
        try {
            if (last != null) { try { last.stop(); } catch (RuntimeException e) { /* уже стоит */ } }
            AudioTrack t = cache.get(spec);
            if (t == null) {
                short[] pcm = synth(spec);
                if (pcm.length == 0) return;
                // 3 = STREAM_MUSIC, 4 = CHANNEL_OUT_MONO, 2 = ENCODING_PCM_16BIT, 0 = MODE_STATIC
                t = new AudioTrack(3, RATE, 4, 2, pcm.length * 2, 0);
                t.write(pcm, 0, pcm.length);
                if (t.getState() != 1) { t.release(); return; }
                cache.put(spec, t);
            } else {
                t.reloadStaticData();
            }
            t.play();
            last = t;
        } catch (RuntimeException e) {
            AudioTrack bad = cache.remove(spec);
            if (bad != null) { try { bad.release(); } catch (RuntimeException e2) { /* пусто */ } }
            last = null;
        }
    }

    static short[] synth(String spec) {
        String[] parts = spec.split(",");
        int total = 0;
        int[] fr = new int[parts.length], ms = new int[parts.length];
        char[] form = new char[parts.length];
        for (int i = 0; i < parts.length; i++) {
            String[] p = parts[i].trim().split(":");
            try {
                fr[i] = Math.max(0, Math.min(8000, Integer.parseInt(p[0].trim())));
                ms[i] = p.length > 1 ? Math.max(0, Math.min(1500, Integer.parseInt(p[1].trim()))) : 0;
            } catch (NumberFormatException e) { fr[i] = 0; ms[i] = 0; }
            String f = p.length > 2 ? p[2].trim() : "";
            form[i] = f.length() > 0 ? f.charAt(0) : 's';
            total += ms[i] * RATE / 1000;
        }
        short[] out = new short[total];
        int pos = 0;
        for (int i = 0; i < parts.length; i++) {
            int n = ms[i] * RATE / 1000, fade = Math.min(n / 4, RATE * 4 / 1000);
            char fm = form[i];
            int attack = Math.min(n / 4, RATE * (fm == 'w' ? 8 : fm == 'a' ? 2 : 3) / 1000);
            for (int k = 0; k < n; k++) {
                double v = 0;
                if (fr[i] > 0) {
                    double x = 2 * Math.PI * fr[i] * k / RATE, t = (double) k / Math.max(1, n);
                    double env = 1;
                    if (fm == 'a') {
                        // зуммер: пила из шести гармоник через мягкое ограничение —
                        // много верхов, громко и жёстко, как у сканера кассы
                        double saw = 0;
                        for (int h = 1; h <= 6; h++) saw += Math.sin(h * x) / h;
                        v = Math.tanh(2.2 * saw) / Math.tanh(2.2);
                    } else if (fm == 'b') {
                        // колокольчик: основной тон + мягкие обертоны, быстрое затухание
                        v = (Math.sin(x) + 0.35 * Math.sin(2 * x) + 0.12 * Math.sin(3 * x)) / 1.3;
                        env = Math.exp(-3.2 * t);
                    } else if (fm == 'w') {
                        // тёплый тон: без резких верхов, затухает медленно
                        v = (Math.sin(x) + 0.25 * Math.sin(2 * x) + 0.17 * Math.sin(3 * x)) / 1.25;
                        env = Math.exp(-1.2 * t);
                    } else if (fm == 'q') {
                        // прямоугольная волна из трёх гармоник — громче на слух, чем синус
                        v = (Math.sin(x) + Math.sin(3 * x) / 3 + Math.sin(5 * x) / 5) / 0.94;
                    } else {
                        v = Math.sin(x);
                    }
                    if (k < attack) env *= (double) k / attack;
                    if (k > n - fade) env *= (double) (n - k) / fade;
                    v *= env;
                }
                out[pos++] = (short) Math.max(-32767, Math.min(32767, Math.round(v * 31000)));
            }
        }
        return out;
    }

    /** Громкость «Музыки» на максимум, пока приложение на экране. */
    synchronized void setLoud(boolean on) { loud = on; if (on) raise(); else restore(); }

    synchronized void raise() {
        if (!loud) return;
        try {
            Object o = act.getSystemService("audio");
            if (!(o instanceof AudioManager)) return;
            AudioManager am = (AudioManager) o;
            int cur = am.getStreamVolume(3), max = am.getStreamMaxVolume(3);
            if (cur < max) { if (savedVol < 0) savedVol = cur; am.setStreamVolume(3, max, 0); }
        } catch (RuntimeException e) { /* режим «Не беспокоить» и т. п. */ }
    }

    synchronized void restore() {
        if (savedVol < 0) return;
        try {
            Object o = act.getSystemService("audio");
            if (o instanceof AudioManager) ((AudioManager) o).setStreamVolume(3, savedVol, 0);
        } catch (RuntimeException e) { /* пусто */ }
        savedVol = -1;
    }

    synchronized void release() {
        for (AudioTrack t : cache.values()) { try { t.release(); } catch (RuntimeException e) { /* пусто */ } }
        cache.clear();
        last = null;
    }
}
