# FitMix

Prototipo navegable (wireframe funcional) de la app FitMix, mostrado dentro de un teléfono Android.

- `index.html`: todo el prototipo en un solo archivo (HTML, CSS y JS, sin dependencias de build).
- Audio de prueba generado en vivo con Web Audio para poder cambiar el BPM (80–175).
- Los datos (favoritos, playlists, perfil) se guardan solo en el navegador de quien lo prueba.

Para verlo en local, abre `index.html` en el navegador.

## Mezclas reales desde Cloudflare R2

`api/tracks.js` es una función de Vercel que lista el bucket y devuelve links firmados (válidos 6 horas).
La app pide un código de acceso antes de mostrar las mezclas reales.

Variables de entorno en Vercel (proyecto **fitmix** → Settings → Environment Variables):

| Variable | Valor |
|---|---|
| `R2_ACCOUNT_ID` | ID de la cuenta de Cloudflare |
| `R2_BUCKET` | `fitmix-audio` |
| `R2_ACCESS_KEY_ID` | Access Key ID del token de R2 (secreto) |
| `R2_SECRET_ACCESS_KEY` | Secret Access Key del token de R2 (secreto) |
| `FITMIX_CODE` | Código de acceso que se comparte con quien prueba la app |

Nombres de archivo: `carpeta-de-genero/TÍTULO - 136 - 140 BPM.mp3`. La carpeta se usa como género y el primer BPM como tempo original.
