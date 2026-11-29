package app.alexandria.desktop.widget

import android.app.Activity
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.widget.ArrayAdapter
import android.widget.ListView
import android.widget.RemoteViews
import android.widget.TextView
import app.alexandria.desktop.R
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Alexandria panel: one widget that shows the panel the person picked (turn order, party HP,
 * quick event, mana, game night, table chat, recording, inventory, the transcript, or a mod's
 * panel). The panels come from the glance (GET /glance?panels=1, built-in ones in
 * librarian/src/features/glance/panels.ts, mods' through core/panels.ts). A panel is fixed row
 * kinds only: a title, up to five label/value lines (a bar when max is set) and two buttons.
 * A button "open:<page>" opens the app at that page of the world; any other button is pressed
 * with POST /glance/panels/<panel>/<button> using the widget key, and the server checks it.
 */
class PanelWidget : AppWidgetProvider() {
  companion object {
    private const val PRESS = "app.alexandria.desktop.PANEL_PRESS"
    private const val PREFS = "alexandria_panels"
    private val LINES = listOf(
      Triple(R.id.p_l1, R.id.p_v1, R.id.p_b1), Triple(R.id.p_l2, R.id.p_v2, R.id.p_b2), Triple(R.id.p_l3, R.id.p_v3, R.id.p_b3),
      Triple(R.id.p_l4, R.id.p_v4, R.id.p_b4), Triple(R.id.p_l5, R.id.p_v5, R.id.p_b5),
    )
    private val ROWS = listOf(R.id.p_r1, R.id.p_r2, R.id.p_r3, R.id.p_r4, R.id.p_r5)
    private val BUTTONS = listOf(R.id.p_btn1, R.id.p_btn2)

    /** Names for the picker before the first glance arrives (the server's built-in panels). */
    val BUILT_IN = linkedMapOf(
      "turn-order" to "Turn order", "party-hp" to "Party HP (GM)", "quick" to "Quick event", "mana" to "Mana",
      "game-night" to "Game night", "chat" to "Table chat", "record" to "Recording", "inventory" to "Inventory", "transcript" to "Transcript",
    )

    fun panelOf(ctx: Context, widget: Int): String? = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("w$widget", null)
    fun setPanel(ctx: Context, widget: Int, panel: String) { ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("w$widget", panel).apply() }
    private fun note(ctx: Context, widget: Int): String? = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("n$widget", null)
    private fun setNote(ctx: Context, widget: Int, text: String?) { ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("n$widget", text).apply() }

    /** Every panel in a glance answer. */
    fun panels(o: JSONObject?): List<JSONObject> {
      val a = o?.optJSONArray("panels") ?: return emptyList()
      return (0 until a.length()).mapNotNull { a.optJSONObject(it) }
    }

    /** Lines that mods add to the character or table widget: "label value · label value". */
    fun placedLine(o: JSONObject, place: String): String? {
      val parts = panels(o).filter { it.optString("place") == place }.flatMap { p ->
        val l = p.optJSONArray("lines") ?: JSONArray()
        (0 until l.length()).mapNotNull { l.optJSONObject(it) }.map { "${it.optString("label")} ${it.optString("value")}".trim() }
      }.filter { it.isNotEmpty() }
      return if (parts.isEmpty()) null else parts.take(4).joinToString(" · ")
    }

    fun update(ctx: Context, ids: IntArray) {
      ctx.sendBroadcast(Intent(ctx, PanelWidget::class.java).setAction(AppWidgetManager.ACTION_APPWIDGET_UPDATE).putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids))
    }
  }

  override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) {
    val link = Glance.link(ctx)
    Glance.cached(ctx)?.let { o -> for (id in ids) mgr.updateAppWidget(id, draw(ctx, id, o, true)) }
    if (link == null) {
      for (id in ids) mgr.updateAppWidget(id, message(ctx, id, ctx.getString(R.string.widget_not_linked)))
      return
    }
    val pending = goAsync()
    Thread {
      try {
        when (val r = Glance.fetch(link)) {
          is Glance.Result.Ok -> { Glance.save(ctx, r.data); for (id in ids) mgr.updateAppWidget(id, draw(ctx, id, r.data, false)) }
          is Glance.Result.Unlinked -> for (id in ids) mgr.updateAppWidget(id, message(ctx, id, ctx.getString(R.string.widget_link_expired)))
          is Glance.Result.Failed -> { if (Glance.cached(ctx) == null) for (id in ids) mgr.updateAppWidget(id, message(ctx, id, r.why)) }
        }
      } finally { pending.finish() }
    }.start()
  }

  override fun onDeleted(ctx: Context, ids: IntArray) {
    val e = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
    for (id in ids) e.remove("w$id").remove("n$id")
    e.apply()
  }

  override fun onReceive(ctx: Context, intent: Intent) {
    if (intent.action != PRESS) return super.onReceive(ctx, intent)
    val widget = intent.getIntExtra("widget", -1)
    val panel = intent.getStringExtra("panel") ?: return
    val button = intent.getStringExtra("button") ?: return
    val l = Glance.link(ctx) ?: return
    setNote(ctx, widget, "…")
    update(ctx, intArrayOf(widget))
    val done = goAsync()
    Thread {
      val text = try {
        val enc = { s: String -> URLEncoder.encode(s, "UTF-8").replace("+", "%20") }
        val c = URL("${l.server}/api/worlds/${l.world}/glance/panels/${enc(panel)}/${enc(button)}").openConnection() as HttpURLConnection
        c.requestMethod = "POST"
        c.connectTimeout = 8000
        c.readTimeout = 8000
        c.doOutput = true
        c.setRequestProperty("Authorization", "Bearer ${l.key}")
        c.setRequestProperty("Content-Type", "application/json")
        c.outputStream.use { it.write("{}".toByteArray()) }
        try {
          if (c.responseCode == 200) JSONObject(c.inputStream.bufferedReader().use { it.readText() }).optString("text").take(120)
          else "Could not do that (${c.responseCode})"
        } finally { c.disconnect() }
      } catch (_: Exception) { "No connection" }
      setNote(ctx, widget, text)
      // Fresh numbers after the press, then every Alexandria widget (the turn moved for all of them).
      Glance.refreshAll(ctx)
      done.finish()
    }.start()
  }

  private fun message(ctx: Context, widget: Int, text: String): RemoteViews {
    val v = RemoteViews(ctx.packageName, R.layout.widget_message)
    v.setTextViewText(R.id.w_message, text)
    v.setOnClickPendingIntent(R.id.w_root, Glance.openApp(ctx, "", 1))
    return v
  }

  private fun draw(ctx: Context, widget: Int, o: JSONObject, stale: Boolean): RemoteViews {
    val v = RemoteViews(ctx.packageName, R.layout.widget_panel)
    val want = panelOf(ctx, widget)
    val p = panels(o).firstOrNull { it.optString("id") == want }
    v.setOnClickPendingIntent(R.id.p_refresh, Glance.refreshIntent(ctx, PanelWidget::class.java, intArrayOf(widget)))
    v.setTextViewText(R.id.p_updated, note(ctx, widget) ?: Glance.updatedText(ctx, o, stale))
    if (p == null) {
      v.setTextViewText(R.id.p_title, BUILT_IN[want] ?: ctx.getString(R.string.widget_panel_name))
      for (r in ROWS) v.setViewVisibility(r, View.GONE)
      v.setViewVisibility(R.id.p_r1, View.VISIBLE)
      v.setTextViewText(R.id.p_l1, if (want == null) ctx.getString(R.string.widget_panel_pick) else ctx.getString(R.string.widget_panel_none))
      v.setTextViewText(R.id.p_v1, "")
      v.setViewVisibility(R.id.p_b1, View.GONE)
      for (b in BUTTONS) v.setViewVisibility(b, View.GONE)
      v.setOnClickPendingIntent(R.id.p_root, Glance.openApp(ctx, Glance.worldPath(o), 7))
      return v
    }
    v.setTextViewText(R.id.p_title, p.optString("title"))
    val lines = p.optJSONArray("lines") ?: JSONArray()
    for ((i, ids) in LINES.withIndex()) {
      val l = if (i < lines.length()) lines.optJSONObject(i) else null
      if (l == null) { v.setViewVisibility(ROWS[i], View.GONE); continue }
      v.setViewVisibility(ROWS[i], View.VISIBLE)
      v.setTextViewText(ids.first, l.optString("label"))
      v.setTextViewText(ids.second, l.optString("value"))
      if (l.has("max") && !l.isNull("max") && l.optInt("max") > 0) {
        v.setViewVisibility(ids.third, View.VISIBLE)
        v.setProgressBar(ids.third, 100, Glance.percent(l.optInt("now"), l.optInt("max")), false)
      } else v.setViewVisibility(ids.third, View.GONE)
    }
    val buttons = p.optJSONArray("buttons") ?: JSONArray()
    for ((i, bid) in BUTTONS.withIndex()) {
      val b = if (i < buttons.length()) buttons.optJSONObject(i) else null
      if (b == null) { v.setViewVisibility(bid, View.GONE); continue }
      v.setViewVisibility(bid, View.VISIBLE)
      v.setTextViewText(bid, b.optString("label").take(20))
      val id = b.optString("id")
      val req = 20000 + (widget * 4 + i) % 10000
      val pi = if (id.startsWith("open:")) Glance.openApp(ctx, Glance.worldPath(o, id.removePrefix("open:").trim('/')), req)
        else PendingIntent.getBroadcast(ctx, req, Intent(ctx, PanelWidget::class.java).setAction(PRESS).putExtra("widget", widget).putExtra("panel", p.optString("id")).putExtra("button", id),
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
      v.setOnClickPendingIntent(bid, pi)
    }
    // A tap on the panel itself: its first "open" button's page, else the world.
    val open = (0 until buttons.length()).mapNotNull { buttons.optJSONObject(it)?.optString("id") }.firstOrNull { it.startsWith("open:") }?.removePrefix("open:")?.trim('/') ?: ""
    v.setOnClickPendingIntent(R.id.p_root, Glance.openApp(ctx, Glance.worldPath(o, open), 30000 + widget % 10000))
    return v
  }
}

/** The picker the launcher opens when a panel widget is placed (or long-pressed, Reconfigure). */
class PanelConfigure : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val widget = intent?.extras?.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID) ?: AppWidgetManager.INVALID_APPWIDGET_ID
    setResult(RESULT_CANCELED, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget))
    if (widget == AppWidgetManager.INVALID_APPWIDGET_ID) { finish(); return }
    setTitle(R.string.widget_panel_pick)
    // The panels this person has (mods' too), from the last glance; the built-in names until then.
    val have = PanelWidget.panels(Glance.cached(this))
    val choices = linkedMapOf<String, String>()
    for (p in have) choices[p.optString("id")] = p.optString("title").ifEmpty { p.optString("id") }
    for ((id, name) in PanelWidget.BUILT_IN) if (!choices.containsKey(id) && have.isEmpty()) choices[id] = name
    for (p in have) if (PanelWidget.BUILT_IN.containsKey(p.optString("id"))) choices[p.optString("id")] = PanelWidget.BUILT_IN[p.optString("id")]!!
    val ids = choices.keys.toList()
    val list = ListView(this)
    list.setBackgroundColor(Color.parseColor("#1C222D"))
    list.adapter = object : ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, ids.map { choices[it]!! }) {
      override fun getView(position: Int, convertView: View?, parent: android.view.ViewGroup): View =
        (super.getView(position, convertView, parent) as TextView).apply { setTextColor(Color.parseColor("#EDE3CF")); setPadding(48, 36, 48, 36) }
    }
    list.setOnItemClickListener { _, _, pos, _ ->
      PanelWidget.setPanel(this, widget, ids[pos])
      PanelWidget.update(this, intArrayOf(widget))
      setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widget))
      finish()
    }
    setContentView(list)
  }
}
