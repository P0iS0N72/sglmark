package ru.sglmark.tsd;

import android.webkit.ValueCallback;

/** Ответ страницы на «Назад»: '1' — обработала сама, иначе — выход. */
@SuppressWarnings("rawtypes")
class BackCallback implements ValueCallback {   // без <String>: мостовой метод дал бы MethodParameters
    private final MainActivity act;

    BackCallback(MainActivity act) { this.act = act; }

    @Override
    public void onReceiveValue(Object v) {
        if (v == null || String.valueOf(v).indexOf('1') < 0) act.finish();
    }
}
