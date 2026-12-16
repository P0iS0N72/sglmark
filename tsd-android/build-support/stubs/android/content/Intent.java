package android.content;
public class Intent {
  public Intent(){}
  public Intent(String action){}
  public Intent(String action, android.net.Uri uri){}
  public Intent setDataAndType(android.net.Uri u, String type){return this;}
  public Intent addFlags(int f){return this;}
  public String getAction(){throw new RuntimeException();}
  public String getStringExtra(String n){throw new RuntimeException();}
  public byte[] getByteArrayExtra(String n){throw new RuntimeException();}
  public int getIntExtra(String n,int d){throw new RuntimeException();}
}
