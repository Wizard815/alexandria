package app.alexandria.desktop.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import app.alexandria.desktop.R
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom

/**
 * Dice (4x1): tap a die to roll it. With the widget linked (the same link as the other
 * widgets) the roll goes to the server, POST /api/worlds/<world>/glance/roll, which puts it in
 * the table chat when a session is running, so the DM sees it. With no link or no connection it
 * is rolled on the phone, and the widget says only you saw it.
 */
class DiceWidget : AppWidgetProvider() {
  companion object {
    private const val ROLL = "app.alexandria.desktop.DICE_ROLL"
    private const val PREFS = "alexandria_dice"
    private val DICE = listOf(R.id.d_4 to 4, R.id.d_6 to 6, R.id.d_8 to 8, R.id.d_10 to 10, R.id.d_12 to 12, R.id.d_20 to 20, R.id.d_100 to 100)
    private val rng = SecureRandom()
  }

  override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) {
    val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    mgr.updateAppWidget(ids, views(ctx, p.getString("total", null), p.getString("line", null)))
  }

  override fun onReceive(ctx: Context, intent: Intent) {
    if (intent.action != ROLL) return super.onReceive(ctx, intent)
    val sides = intent.getIntExtra("sides", 0)
    if (sides !in setOf(4, 6, 8, 10, 12, 20, 100)) return
    draw(ctx, "…", "Rolling a d$sides")
    val done = goAsync()
    Thread {
      try {
        val (total, line) = roll(ctx, sides)
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("total", total).putString("line", line).apply()
        draw(ctx, total, line)
      } finally { done.finish() }
    }.start()
  }

  /** Blocking: the total and a line saying where it went. */
  private fun roll(ctx: Context, sides: Int): Pair<String, String> {
    val l = Glance.link(ctx)
    if (l != null) {
      try {
        val c = URL("${l.server}/api/worlds/${l.world}/glance/roll").openConnection() as HttpURLConnection
        c.requestMethod = "POST"
        c.connectTimeout = 6000
        c.readTimeout = 6000
        c.doOutput = true
        c.setRequestProperty("Authorization", "Bearer ${l.key}")
        c.setRequestProperty("Content-Type", "application/json")
        c.outputStream.use { it.write(JSONObject().put("dice", "1d$sides").toString().toByteArray()) }
        try {
          if (c.responseCode == 200) {
            val o = JSONObject(c.inputStream.bufferedReader().use { it.readText() })
            val total = o.optJSONObject("roll")?.optInt("total") ?: 0
            val nat = if (sides == 20 && total == 20) " · natural 20!" else if (sides == 20 && total == 1) " · natural 1" else ""
            return total.toString() to (if (o.optBoolean("posted")) "d$sides at the table$nat" else "d$sides · no session, only you saw it$nat")
          }
        } finally { c.disconnect() }
      } catch (_: Exception) { /* offline: roll here */ }
    }
    val total = rng.nextInt(sides) + 1
    return total.toString() to (if (l == null) "d$sides · on this phone (link the widget to roll at the table)" else "d$sides · offline, only on this phone")
  }

  private fun draw(ctx: Context, total: String?, line: String?) {
    val mgr = AppWidgetManager.getInstance(ctx)
    val ids = mgr.getAppWidgetIds(ComponentName(ctx, DiceWidget::class.java))
    if (ids.isNotEmpty()) mgr.updateAppWidget(ids, views(ctx, total, line))
  }

  private fun views(ctx: Context, total: String?, line: String?): RemoteViews {
    val v = RemoteViews(ctx.packageName, R.layout.widget_dice)
    v.setTextViewText(R.id.d_total, total ?: "–")
    v.setTextViewText(R.id.d_line, line ?: ctx.getString(R.string.widget_dice_hint))
    for ((id, sides) in DICE) {
      val i = Intent(ctx, DiceWidget::class.java).setAction(ROLL).putExtra("sides", sides)
      v.setOnClickPendingIntent(id, PendingIntent.getBroadcast(ctx, 7400 + sides, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    }
    val world = Glance.link(ctx)?.world
    v.setOnClickPendingIntent(R.id.d_total, Glance.openApp(ctx, if (world != null) "/w/$world/chat" else "", 6))
    return v
  }
}
