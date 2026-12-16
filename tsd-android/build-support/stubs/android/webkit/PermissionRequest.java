package android.webkit;
public abstract class PermissionRequest {
  public abstract String[] getResources();
  public abstract void grant(String[] resources);
  public abstract void deny();
}
