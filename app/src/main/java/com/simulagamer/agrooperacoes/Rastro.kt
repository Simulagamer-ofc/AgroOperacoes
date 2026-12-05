package com.simulagamer.agrooperacoes

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Rastro da operação com a tela desligada: serviço em primeiro plano (aviso fixo "Gravando rastro" na barra) que
 * grava o GPS do aparelho — só os satélites, funciona sem internet — num arquivo do app, uma linha por ponto
 * (lat,lon,precisão,segundos). A página busca os pontos novos quando está aberta (rastroPontos) e grava na operação.
 */
class RastroServico : Service(), LocationListener {
    companion object {
        private const val CANAL = "rastro"
        private const val NOTIF = 4711
        @Volatile var ativo = false
            private set

        private fun arquivo(ctx: Context) = File(ctx.filesDir, "rastro.txt")

        fun iniciar(ctx: Context, titulo: String): Boolean {
            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return false
            ContextCompat.startForegroundService(ctx, Intent(ctx, RastroServico::class.java).putExtra("titulo", titulo))
            return true
        }

        fun parar(ctx: Context) { ctx.stopService(Intent(ctx, RastroServico::class.java)) }

        fun limpar(ctx: Context) { arquivo(ctx).delete() }

        /** Pontos gravados a partir da linha `desde`: {"total": n, "pontos": [[lat, lon, precisão, segundos], ...]} */
        fun pontos(ctx: Context, desde: Int): String {
            val f = arquivo(ctx)
            val linhas = if (f.exists()) f.readLines() else emptyList()
            val lista = JSONArray()
            for (i in desde.coerceAtLeast(0) until linhas.size) {
                val p = linhas[i].split(',')
                if (p.size < 4) continue
                val lat = p[0].toDoubleOrNull() ?: continue
                val lon = p[1].toDoubleOrNull() ?: continue
                lista.put(JSONArray().put(lat).put(lon).put(p[2].toDoubleOrNull() ?: 0.0).put(p[3].toLongOrNull() ?: 0L))
            }
            return JSONObject().put("total", linhas.size).put("pontos", lista).put("ativo", ativo).toString()
        }
    }

    private var gps: LocationManager? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val nm = getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CANAL) == null) {
            nm.createNotificationChannel(NotificationChannel(CANAL, "Rastro da operação", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Aviso fixo enquanto o rastro da operação é gravado"
            })
        }
        val abrir = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val aviso = NotificationCompat.Builder(this, CANAL)
            .setSmallIcon(R.drawable.ic_al_trator)
            .setContentTitle(intent?.getStringExtra("titulo") ?: "Gravando rastro")
            .setContentText("Gravando pelo GPS, mesmo com a tela desligada. Toque para abrir.")
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(abrir)
            .build()
        ServiceCompat.startForeground(this, NOTIF, aviso, if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0)
        if (!ativo) {
            try {
                gps = getSystemService(Context.LOCATION_SERVICE) as LocationManager
                gps?.requestLocationUpdates(LocationManager.GPS_PROVIDER, 2000L, 3f, this, Looper.getMainLooper())
                ativo = true
            } catch (e: SecurityException) {
                stopSelf()
            }
        }
        return START_STICKY
    }

    override fun onLocationChanged(l: Location) {
        if (!l.hasAccuracy() || l.accuracy > 30f) return
        runCatching { arquivo(this).appendText("${l.latitude},${l.longitude},${l.accuracy},${l.time / 1000}\n") }
    }

    // Aparelhos antigos (Android 8 a 10) chamam estes sem implementação padrão
    @Deprecated("Android antigo")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}

    override fun onDestroy() {
        runCatching { gps?.removeUpdates(this) }
        ativo = false
        super.onDestroy()
    }
}
