package lab.friend;

import android.app.Activity;
import android.content.Intent;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;

/** Stands in for WhatsApp: takes the photos somebody shares, and checks that every one of them arrived whole and opens. */
public class Main extends Activity {
  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    TextView says = new TextView(this);
    says.setTextSize(28);
    says.setPadding(60, 300, 60, 60);
    setContentView(says);
    Intent i = getIntent();
    ArrayList<Uri> all = new ArrayList<>();
    if (Intent.ACTION_SEND_MULTIPLE.equals(i.getAction())) { ArrayList<Uri> many = i.getParcelableArrayListExtra(Intent.EXTRA_STREAM); if (many != null) all.addAll(many); }
    else { Uri one = i.getParcelableExtra(Intent.EXTRA_STREAM); if (one != null) all.add(one); }
    StringBuilder list = new StringBuilder();
    int good = 0;
    for (Uri u : all) {
      try (InputStream in = getContentResolver().openInputStream(u)) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] part = new byte[65536];
        for (int n; (n = in.read(part)) > 0; ) out.write(part, 0, n);
        BitmapFactory.Options size = new BitmapFactory.Options();
        size.inSampleSize = 8;
        boolean opens = BitmapFactory.decodeByteArray(out.toByteArray(), 0, out.size(), size) != null;
        if (opens) good++;
        list.append(' ').append(size.outMimeType).append(':').append(out.size()).append(opens ? "" : ":BROKEN");
      } catch (Exception e) { list.append(" ERROR:").append(e); }
    }
    Log.i("friend", "got " + all.size() + ", " + good + " open:" + list);
    says.setText(good + " photos arrived");
  }
}
