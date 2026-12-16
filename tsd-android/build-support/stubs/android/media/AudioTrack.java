package android.media;
public class AudioTrack {
  public static final int MODE_STATIC = 0; public static final int STATE_INITIALIZED = 1;
  public AudioTrack(int streamType,int sampleRate,int channelConfig,int audioFormat,int bufferSizeInBytes,int mode){}
  public int write(short[] data,int offset,int size){return 0;}
  public void play(){} public void stop(){} public void pause(){} public void release(){}
  public int reloadStaticData(){return 0;} public int getState(){return 0;}
  public int setPlaybackHeadPosition(int pos){return 0;}
}
