package ru.sglmark.tsd;

import android.speech.tts.TextToSpeech;

import java.util.Locale;

/**
 * Голосовой счётчик: синтез речи Android (русский голос). Создаётся при первой
 * фразе; пока движок запускается, последняя фраза ждёт и звучит после запуска.
 * Состояние для страницы: init — запускается, ok — говорит, nolang — нет
 * русского голоса (установите «Синтезатор речи Google» или RHVoice), none —
 * синтеза речи на устройстве нет.
 */
class Speaker implements TextToSpeech.OnInitListener {
    private final MainActivity act;
    private TextToSpeech tts;
    private String state = "";
    private String pending;

    Speaker(MainActivity act) { this.act = act; }

    synchronized void say(String text) {
        if (text == null || text.length() == 0 || text.length() > 300) return;
        if ("none".equals(state) || "nolang".equals(state)) return;
        if (tts == null) {
            state = "init";
            pending = text;
            try { tts = new TextToSpeech(act, this); }
            catch (RuntimeException e) { state = "none"; tts = null; }
            catch (LinkageError e) { state = "none"; tts = null; }
            return;
        }
        if (!"ok".equals(state)) { pending = text; return; }
        speakNow(text);
    }

    private void speakNow(String text) {
        try { tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, "sgl"); }
        catch (LinkageError e) {                       // Android 4.x: старый вызов
            try { tts.speak(text, TextToSpeech.QUEUE_FLUSH, null); } catch (RuntimeException e2) { /* молчим */ }
        }
        catch (RuntimeException e) { /* движок занят или остановлен */ }
    }

    @Override
    public synchronized void onInit(int status) {
        if (status != TextToSpeech.SUCCESS || tts == null) { state = "none"; pending = null; return; }
        int r;
        try { r = tts.setLanguage(new Locale("ru", "RU")); }
        catch (RuntimeException e) { r = TextToSpeech.LANG_NOT_SUPPORTED; }
        if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) { state = "nolang"; pending = null; return; }
        try { tts.setSpeechRate(1.15f); } catch (RuntimeException e) { /* по умолчанию */ }
        state = "ok";
        if (pending != null) { String t = pending; pending = null; speakNow(t); }
    }

    synchronized String state() {
        if (tts == null && state.length() == 0) return "";
        return state;
    }

    /** Проверка голоса после установки русского синтеза: начать заново. */
    synchronized void reset() {
        if (tts != null) { try { tts.shutdown(); } catch (RuntimeException e) { /* уже остановлен */ } }
        tts = null;
        state = "";
    }

    synchronized void release() { reset(); }
}
