package android.app;
import android.content.Context; import android.os.Bundle; import android.view.View; import android.view.Window;
public class Activity extends Context {
  protected void onCreate(Bundle b){} protected void onResume(){} protected void onPause(){} protected void onDestroy(){}
  public void onBackPressed(){}
  public void setContentView(View v){}
  public Window getWindow(){throw new RuntimeException();}
  public final boolean requestWindowFeature(int f){return false;}
  public void finish(){}
  public final void requestPermissions(String[] p,int code){}
  public void onRequestPermissionsResult(int code,String[] p,int[] r){}
  public final void setVolumeControlStream(int s){}
  public final void runOnUiThread(Runnable r){}
}
