# WhatsAppStickerBot

Bot privado de WhatsApp para stickers con audio. Baileys 7.0.0-rc14, Node.js 22 y FFmpeg en Docker. No es una integración oficial de WhatsApp.

## Revisión sound-3

- `.sa`: video con sonido, hasta 10 segundos por defecto.
- `.sa 5`: conserva el límite de cinco segundos de sound-1.
- `.sa 10 alta`, `.sa 10 equilibrada`, `.sa 10 ligera`: perfiles de calidad, con compresión adaptativa.
- `.s`: imagen o video sin sonido; los videos admiten las mismas opciones de duración y calidad. También se admite `.s.`.
- `.sas [1-10] [alta|equilibrada|ligera]`: primer fotograma de un video con su audio (experimental).
- Los archivos enviados como documentos con MIME de video o imagen también se admiten.
- Los trabajos avisan al inicio; los errores incluyen la fase y un diagnóstico local sin credenciales.
- `.inspect`: responder a un sticker recibido; revisa metadatos de recepción reciente y cita. No detectar el campo 26 no demuestra ausencia de audio.
- `.status`: memoria RSS de Node, tiempo activo y estado de conversión.
- `.ping`, `.help`.

Los comandos de conversión se envían como pie de imagen/video o como respuesta al medio. No se alargan artificialmente los videos cortos. El audio de diez segundos y su reenvío ya se han confirmado en sound-2. Las nuevas conversiones y verificaciones de sound-3 requieren validación de extremo a extremo en WhatsApp.

## Actualización
```bash
git pull --ff-only origin main
sudo docker compose up -d --build
sudo docker compose logs -f --tail=40 bot
```
Mantener .env y el volumen auth. No ejecutar down -v al actualizar.

## Restauración
La rama stable/sound-1 conserva el primer envío sonoro confirmado; backup/sound-2 conserva la versión de diez segundos anterior a estas mejoras. Para regresar temporalmente:
```bash
git fetch origin
git switch --detach origin/stable/sound-1
sudo docker compose up -d --build
```
Para volver al desarrollo: `git switch main` y actualizar de nuevo.

## Límites
Medios de entrada de hasta 30 MiB, un trabajo simultáneo, WebP de 512x512 con bordes transparentes, hasta 500000 bytes animado o 100000 estático. Los perfiles de emergencia reducen el detalle interno y los FPS, no la duración solicitada ni el tamaño del lienzo. El audio Opus se codifica a 48 kbit/s objetivo y se comprueba su decodificación e integridad antes de enviar. Las comprobaciones locales no garantizan reproducción en el cliente. No se publican puertos. Las credenciales de sesión se guardan únicamente en el volumen local de Docker.
