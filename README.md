# WhatsAppStickerBot

Bot privado de WhatsApp para stickers con audio. Baileys 7.0.0-rc14, Node.js 22 y FFmpeg en Docker. No es una integración oficial de WhatsApp.

## Revisión sound-6

- `.sa`: video con sonido, hasta 10 segundos por defecto.
- `.sa 5`: conserva el límite de cinco segundos de sound-1.
- `.sa 10 alta`, `.sa 10 equilibrada`, `.sa 10 ligera`: perfiles de calidad, con compresión adaptativa.
- `.s`: imagen o video sin sonido; los videos admiten las mismas opciones de duración y calidad. También se admite `.s.`.
- `.sas [1-10] [alta|equilibrada|ligera]`: primer fotograma de un video con su audio, codificado como dos fotogramas idénticos (experimental).
- `.sa prueba` o `.sas prueba`: comprueba la descarga del audio subido y envía la misma referencia como audio independiente para comparar.
- Todos los stickers nuevos incluyen la firma fija `🌸 ⋆ Eternal Stickers ⋆ 🌸` / `🌸 creador por andro x ka-chito! 🌸`. No existe comando para modificarla; un tercero aún puede alterar los metadatos con herramientas externas.
- `.sa compatible prueba` o `.sas compatible prueba`: alternativa experimental Opus CBR a 32 kbps, con normalización de timestamps. El perfil compatible CBR32 es ahora el predeterminado; `.sa original` recupera VBR48. `prueba` sigue siendo opcional.
- Docker usa `restart: unless-stopped` para recuperar el bot después de reiniciar el servidor si Docker arranca automáticamente.
- Los archivos enviados como documentos con MIME de video o imagen también se admiten.
- Los trabajos avisan al inicio; los errores incluyen la fase y un diagnóstico local sin credenciales.
- `.inspect`: responder a un sticker recibido; revisa metadatos de recepción reciente y cita. No detectar el campo 26 no demuestra ausencia de audio.
- `.status`: memoria RSS de Node, memoria actual y pico del contenedor (si cgroup v2 los expone), tiempo activo y estado de conversión.
- `.ping`, `.help`.

Los comandos de conversión se envían como pie de imagen/video o como respuesta al medio. No se alargan artificialmente los videos cortos. El audio de diez segundos y su reenvío ya se han confirmado en sound-2. En sound-3 se confirmaron la compresión, el recorte a diez segundos y los stickers sin audio; los fallos de reproducción ocasionales siguen bajo investigación. En sound-4 el propietario confirmó que la firma y las funciones generales funcionan; un video sigue presentando audio irreproducible. El propietario confirmó que `.sa compatible prueba` resuelve el video problemático en sound-5. En sound-6 queda por validar el perfil compatible sin `prueba` y las funciones nuevas.

## Audio independiente y recorte
1. Responde con `.audio` a la imagen, video o sticker deseado. Puedes elegir duración y calidad en este primer paso: `.audio 5 alta`.
2. En los siguientes cinco minutos, envía una nota de voz o un audio y respóndele con `.audio`. Un documento de audio puede incluir ese comando como pie.
3. El bot utiliza el perfil compatible y añade la firma fija. Si el original es animado, el audio se limita a su duración; no se alarga una animación para acomodar un audio mayor. Los stickers animados existentes deben medir 512 × 512 y caber en los límites del bot; no se recodifican.

`.recortar` crea un sticker sin sonido con recorte cuadrado centrado. `.recortar sa` crea uno con sonido a partir de video. También se admite `.sa recortar`.

## Administración
Solo el propietario puede ejecutar `.adduser +525512345678`, `.deluser +525512345678`, `.users` y `.stats`. Ejemplo de número ficticio de formato. Los invitados deben escribir en privado; no se habilitan grupos. Máximo 30 invitados, 5 intentos de conversión por invitado cada cinco minutos y diez segundos entre intentos; un solo trabajo simultáneo para todo el bot. La lista y los contadores se conservan en `/app/auth/eternal-store.json`. Las estadísticas comienzan en sound-6 y contabilizan envíos al transporte, no reproducción confirmada. Los límites temporales y selecciones de medios están en memoria y se reinician al reiniciar el proceso. Si no puede verificarse el número de un invitado, se rechaza el acceso.

## Actualización
```bash
git pull --ff-only origin main
sudo docker compose up -d --build
sudo docker compose logs -f --tail=40 bot
```
Mantener .env y el volumen auth. No ejecutar down -v al actualizar.

## Restauración
La rama stable/sound-1 conserva el primer envío sonoro confirmado; backup/sound-2 conserva la primera versión de diez segundos; backup/sound-3 conserva la revisión previa a la firma y backup/sound-4 conserva la versión anterior a la firma sakura; stable/sound-5 conserva la versión validada antes de los nuevos comandos. Para regresar temporalmente:
```bash
git fetch origin
git switch --detach origin/stable/sound-5
sudo docker compose up -d --build
```
Para volver al desarrollo: `git switch main` y actualizar de nuevo.

## Límites
Medios de entrada de hasta 30 MiB, un trabajo simultáneo, WebP de 512x512 con bordes transparentes, hasta 500000 bytes animado o 100000 estático. Los perfiles de emergencia reducen el detalle interno y los FPS, no la duración solicitada ni el tamaño del lienzo. El audio Opus se codifica a 32 kbit/s CBR por defecto (48 kbit/s variable con original) y se comprueba su decodificación e integridad antes de enviar. Las comprobaciones locales no garantizan reproducción en el cliente. No se publican puertos. Las credenciales de sesión se guardan únicamente en el volumen local de Docker.
