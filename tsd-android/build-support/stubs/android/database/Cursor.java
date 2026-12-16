package android.database;
public interface Cursor {
  boolean moveToFirst(); boolean moveToNext(); int getColumnIndex(String n); String getString(int i); int getInt(int i); long getLong(int i); void close();
}
