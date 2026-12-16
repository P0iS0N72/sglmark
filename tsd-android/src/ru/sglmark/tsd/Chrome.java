package ru.sglmark.tsd;

import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;

/** Камера для страницы (getUserMedia): запрос разрешения передаётся в MainActivity. */
class Chrome extends WebChromeClient {
    private final MainActivity act;

    Chrome(MainActivity act) { this.act = act; }

    @Override
    public void onPermissionRequest(PermissionRequest r) { act.onCamRequest(r); }
}
