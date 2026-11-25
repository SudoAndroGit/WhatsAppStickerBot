# WhatsAppStickerBot

Bot privado de WhatsApp para stickers con audio. Baileys 7.0.0-rc14, Node.js 22 y FFmpeg en Docker. No es una integración oficial de WhatsApp.

## Revisión sound-2

- `.sa`: video con sonido, hasta 10 segundos por defecto.
- `.sa 5`: conserva el límite de cinco segundos de sound-1.
- `.sa 10 alta`, `.sa 10 equilibrada`, `.sa 10 ligera`: perfiles de calidad, con compresión adaptativa.
- `.s`: imagen o video sin sonido; los videos admiten las mismas opciones de duración y calidad.
- `.inspect`: responder a un sticker recibido; revisa metadatos de recepción reciente y cita. No detectar el campo 26 no demuestra ausencia de audio.
- `.status`: memoria RSS de Node, tiempo activo y estado de conversión.
- `.ping`, `.help`.

Los comandos de conversión se envían como pie de imagen/video o como respuesta al medio. No se alargan artificialmente los videos cortos. El audio de 10 segundos y las nuevas funciones aún requieren validación de extremo a extremo en WhatsApp.

## Actualización
```bash
git pull --ff-only origin main
sudo docker compose up -d --build
sudo docker compose logs -f --tail=40 bot
```
Mantener .env y el volumen auth. No ejecutar down -v al actualizar.

## Restauración
La rama stable/sound-1 conserva el primer envío sonoro confirmado. Para regresar temporalmente:
```bash
git fetch origin
git switch --detach origin/stable/sound-1
sudo docker compose up -d --build
```
Para volver al desarrollo: `git switch main` y actualizar de nuevo.

## Límites
Medios de entrada de hasta 15 MB, un trabajo simultáneo, WebP de 512x512 con bordes transparentes, hasta 500000 bytes animado o 100000 estático. El audio Opus se codifica a 48 kbit/s objetivo. No se publican puertos. Las credenciales de sesión se guardan únicamente en el volumen local de Docker.
