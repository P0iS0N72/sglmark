package ru.sglmark.tsd;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Рассылка сканера Urovo → страница. */
class ScanReceiver extends BroadcastReceiver {
    private final MainActivity act;

    ScanReceiver(MainActivity act) { this.act = act; }

    @Override
    public void onReceive(Context c, Intent i) { act.deliver(MainActivity.readScan(i)); }
}
