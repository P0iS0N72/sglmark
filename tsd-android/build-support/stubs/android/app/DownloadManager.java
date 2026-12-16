package android.app;
import android.database.Cursor; import android.net.Uri;
/* Поля не final-константы: javac не должен подставлять значения заглушки. */
public class DownloadManager {
  public long enqueue(Request r){throw new RuntimeException();}
  public int remove(long... ids){throw new RuntimeException();}
  public Cursor query(Query q){throw new RuntimeException();}
  public Uri getUriForDownloadedFile(long id){throw new RuntimeException();}
  public static class Request {
    public Request(Uri u){}
    public Request setMimeType(String t){return this;}
    public Request setTitle(CharSequence t){return this;}
    public Request setDescription(CharSequence t){return this;}
    public Request setNotificationVisibility(int v){return this;}
    public Request setDestinationInExternalPublicDir(String dirType,String subPath){return this;}
  }
  public static class Query {
    public Query setFilterById(long... ids){return this;}
  }
}
