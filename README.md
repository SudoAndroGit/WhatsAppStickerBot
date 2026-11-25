# WhatsAppStickerBot

Bot privado de WhatsApp para stickers con audio. Baileys 7.0.0-rc14, Node.js 22 y FFmpeg en Docker. No es una integración oficial de WhatsApp.

## Revisión sound-5

- `.sa`: video con sonido, hasta 10 segundos por defecto.
- `.sa 5`: conserva el límite de cinco segundos de sound-1.
- `.sa 10 alta`, `.sa 10 equilibrada`, `.sa 10 ligera`: perfiles de calidad, con compresión adaptativa.
- `.s`: imagen o video sin sonido; los videos admiten las mismas opciones de duración y calidad. También se admite `.s.`.
- `.sas [1-10] [alta|equilibrada|ligera]`: primer fotograma de un video con su audio, codificado como dos fotogramas idénticos (experimental).
- `.sa prueba` o `.sas prueba`: comprueba la descarga del audio subido y envía la misma referencia como audio independiente para comparar.
- Todos los stickers nuevos incluyen la firma fija `🌸 ⋆ Eternal Stickers ⋆ 🌸` / `🌸 creador por andro x ka-chito! 🌸`. No existe comando para modificarla; un tercero aún puede alterar los metadatos con herramientas externas.
- `.sa compatible prueba` o `.sas compatible prueba`: alternativa experimental Opus CBR a 32 kbps, con normalización de timestamps. El perfil normal de 48 kbps sigue siendo el predeterminado.
- Docker usa `restart: unless-stopped` para recuperar el bot después de reiniciar el servidor si Docker arranca automáticamente.
- Los archivos enviados como documentos con MIME de video o imagen también se admiten.
- Los trabajos avisan al inicio; los errores incluyen la fase y un diagnóstico local sin credenciales.
- `.inspect`: responder a un sticker recibido; revisa metadatos de recepción reciente y cita. No detectar el campo 26 no demuestra ausencia de audio.
- `.status`: memoria RSS de Node, memoria actual y pico del contenedor (si cgroup v2 los expone), tiempo activo y estado de conversión.
- `.ping`, `.help`.

Los comandos de conversión se envían como pie de imagen/video o como respuesta al medio. No se alargan artificialmente los videos cortos. El audio de diez segundos y su reenvío ya se han confirmado en sound-2. En sound-3 se confirmaron la compresión, el recorte a diez segundos y los stickers sin audio; los fallos de reproducción ocasionales siguen bajo investigación. En sound-4 el propietario confirmó que la firma y las funciones generales funcionan; un video sigue presentando audio irreproducible. El nuevo perfil alternativo de sound-5 aún requiere prueba en WhatsApp.

## Actualización
```bash
git pull --ff-only origin main
sudo docker compose up -d --build
sudo docker compose logs -f --tail=40 bot
```
Mantener .env y el volumen auth. No ejecutar down -v al actualizar.

## Restauración
La rama stable/sound-1 conserva el primer envío sonoro confirmado; backup/sound-2 conserva la primera versión de diez segundos; backup/sound-3 conserva la revisión previa a la firma y backup/sound-4 conserva la versión anterior a la firma sakura. Para regresar temporalmente:
```bash
git fetch origin
git switch --detach origin/stable/sound-1
sudo docker compose up -d --build
```
Para volver al desarrollo: `git switch main` y actualizar de nuevo.

## Límites
Medios de entrada de hasta 30 MiB, un trabajo simultáneo, WebP de 512x512 con bordes transparentes, hasta 500000 bytes animado o 100000 estático. Los perfiles de emergencia reducen el detalle interno y los FPS, no la duración solicitada ni el tamaño del lienzo. El audio Opus se codifica a 48 kbit/s objetivo y se comprueba su decodificación e integridad antes de enviar. Las comprobaciones locales no garantizan reproducción en el cliente. No se publican puertos. Las credenciales de sesión se guardan únicamente en el volumen local de Docker.
