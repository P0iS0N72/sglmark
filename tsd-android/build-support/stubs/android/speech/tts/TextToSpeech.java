package android.speech.tts;
import android.content.Context; import android.os.Bundle;
public class TextToSpeech {
  public static final int SUCCESS=0, ERROR=-1, QUEUE_FLUSH=0, QUEUE_ADD=1, LANG_MISSING_DATA=-1, LANG_NOT_SUPPORTED=-2;
  public interface OnInitListener { void onInit(int status); }
  public TextToSpeech(Context c, OnInitListener l){throw new RuntimeException();}
  public int setLanguage(java.util.Locale l){throw new RuntimeException();}
  public int setSpeechRate(float r){throw new RuntimeException();}
  public int speak(CharSequence t,int q,Bundle p,String id){throw new RuntimeException();}
  public int speak(String t,int q,java.util.HashMap<String,String> p){throw new RuntimeException();}
  public int stop(){throw new RuntimeException();}
  public void shutdown(){}
}
