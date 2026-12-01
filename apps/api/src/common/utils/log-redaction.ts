/**
 * Schwärzt sensible Query-Parameter in Request-URLs, bevor sie ins Log geschrieben
 * werden.
 *
 * Hintergrund: Fastifys Standard-Logger schreibt pro Request die komplette URL.
 * Bei der Kartensuche steht darin der Standort der Nutzerin bzw. des Nutzers
 * (`lat`/`lng`, Kartenausschnitt `minLat`…), beim Magic-Link-Login der Token
 * (`/auth/verify?token=…`). Beides gehört nicht in Logdateien (Datenschutz,
 * revDSG/DSGVO: Datenminimierung). Pfad und übrige Parameter bleiben lesbar,
 * damit sich Fehler weiterhin nachvollziehen lassen.
 */

export const REDACTED = '[redacted]';

/** Parameter-Namen (klein geschrieben), deren Wert nie im Log erscheinen darf. */
const SENSITIVE_PARAMS = new Set([
  // Standort / Kartenausschnitt
  'lat',
  'lng',
  'lon',
  'latitude',
  'longitude',
  'minlat',
  'maxlat',
  'minlng',
  'maxlng',
  'bbox',
  'center',
  'near',
  // Zugangsdaten und Kennungen
  'token',
  'sessionid',
  'code',
  'key',
  'apikey',
  'api_key',
  'secret',
  'password',
  '__uid',
]);

function paramName(rawKey: string): string {
  let key = rawKey;
  try {
    key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
  } catch {
    // Ungültige Prozent-Kodierung: Rohwert verwenden
  }
  // `lat[]=1` (Array-Schreibweise) wie `lat` behandeln
  return key.replace(/\[\]$/, '').toLowerCase();
}

/** Ersetzt die Werte sensibler Query-Parameter durch `[redacted]`. */
export function redactUrl(url: string): string {
  const q = url.indexOf('?');
  if (q === -1) return url;

  const path = url.slice(0, q);
  const query = url
    .slice(q + 1)
    .split('&')
    .map((pair) => {
      if (pair === '') return pair;
      const eq = pair.indexOf('=');
      const rawKey = eq === -1 ? pair : pair.slice(0, eq);
      return SENSITIVE_PARAMS.has(paramName(rawKey)) ? `${rawKey}=${REDACTED}` : pair;
    })
    .join('&');

  return `${path}?${query}`;
}

/** Minimale Form des Fastify-Requests (vermeidet eine direkte Abhängigkeit auf `fastify`). */
interface LoggableRequest {
  method?: string;
  url?: string;
  hostname?: string;
  ip?: string;
  headers?: Record<string, unknown>;
  socket?: { remotePort?: number };
}

/**
 * Request-Serializer für den Fastify/Pino-Logger. Entspricht dem Standard von
 * Fastify (method, url, version, hostname, remoteAddress, remotePort), schwärzt
 * aber die URL.
 */
export function requestLogSerializer(req: LoggableRequest) {
  const version = req.headers?.['accept-version'];
  return {
    method: req.method,
    url: typeof req.url === 'string' ? redactUrl(req.url) : req.url,
    version: typeof version === 'string' ? version : undefined,
    hostname: req.hostname,
    remoteAddress: req.ip,
    remotePort: req.socket?.remotePort,
  };
}
