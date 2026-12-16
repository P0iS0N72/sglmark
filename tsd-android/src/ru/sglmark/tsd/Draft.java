package ru.sglmark.tsd;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/**
 * Резервная копия незавершённого отчёта в файле приложения. localStorage
 * WebView пишет на диск с задержкой — если ТСД разрядился или приложение
 * закрыли сразу после скана, последние коды могли пропасть. Файл пишется
 * сразу (через временный и переименование — без «половинок»), страница при
 * запуске сверяет его с отчётом в памяти и восстанавливает недостающее.
 *
 * Формат: первая строка — весь отчёт (save), дальше по строке на каждый
 * новый код (add — дописывается в конец, файл целиком не переписывается).
 */
class Draft {
    private final MainActivity act;

    Draft(MainActivity act) { this.act = act; }

    private File file() { return new File(act.getFilesDir(), "draft.json"); }

    synchronized boolean save(String json) {
        if (json == null) return false;
        File f = file(), tmp = new File(f.getPath() + ".tmp");
        FileOutputStream out = null;
        try {
            out = new FileOutputStream(tmp);
            out.write((json + "\n").getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
            out.close();
            out = null;
            return tmp.renameTo(f);
        } catch (IOException e) {
            return false;
        } finally {
            if (out != null) { try { out.close(); } catch (IOException e) { /* уже закрыт */ } }
        }
    }

    /** Дописать строку (новый код) к уже сохранённому отчёту. Нет файла — false. */
    synchronized boolean add(String line) {
        if (line == null) return false;
        File f = file();
        if (!f.exists()) return false;
        FileOutputStream out = null;
        try {
            out = new FileOutputStream(f, true);
            out.write((line + "\n").getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
            out.close();
            out = null;
            return true;
        } catch (IOException e) {
            return false;
        } finally {
            if (out != null) { try { out.close(); } catch (IOException e) { /* уже закрыт */ } }
        }
    }

    synchronized String load() {
        File f = file();
        if (!f.exists()) return "";
        FileInputStream in = null;
        try {
            in = new FileInputStream(f);
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
            return new String(b.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return "";
        } finally {
            if (in != null) { try { in.close(); } catch (IOException e) { /* уже закрыт */ } }
        }
    }

    synchronized void clear() {
        File f = file();
        if (f.exists() && !f.delete()) f.deleteOnExit();
    }
}
