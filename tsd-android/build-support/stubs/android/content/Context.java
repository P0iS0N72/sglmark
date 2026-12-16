package android.content;
public abstract class Context {
  public Intent registerReceiver(BroadcastReceiver r, IntentFilter f){throw new RuntimeException();}
  public void unregisterReceiver(BroadcastReceiver r){throw new RuntimeException();}
  public Object getSystemService(String name){throw new RuntimeException();}
  public void startActivity(Intent i){throw new RuntimeException();}
  public String getPackageName(){throw new RuntimeException();}
  public int checkSelfPermission(String p){throw new RuntimeException();}
  public java.io.File getFilesDir(){throw new RuntimeException();}
}
