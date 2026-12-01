import { describe, it, expect } from 'vitest';
import { redactUrl, requestLogSerializer, REDACTED } from './log-redaction';

describe('redactUrl', () => {
  it('schwärzt Standort-Parameter der Umkreissuche', () => {
    expect(redactUrl('/toilets?lng=7.4474&lat=46.9481&radius=3000')).toBe(
      `/toilets?lng=${REDACTED}&lat=${REDACTED}&radius=3000`,
    );
  });

  it('schwärzt den Kartenausschnitt (Bounds)', () => {
    expect(
      redactUrl('/toilets/viewport?minLng=7.1&minLat=46.8&maxLng=7.6&maxLat=47.1&category=public'),
    ).toBe(
      `/toilets/viewport?minLng=${REDACTED}&minLat=${REDACTED}&maxLng=${REDACTED}&maxLat=${REDACTED}&category=public`,
    );
  });

  it('schwärzt den Magic-Link-Token und die Session-Kennung', () => {
    expect(redactUrl('/auth/verify?token=abc123XYZ')).toBe(`/auth/verify?token=${REDACTED}`);
    expect(redactUrl('/auth/poll?sessionId=s-1&x=1')).toBe(`/auth/poll?sessionId=${REDACTED}&x=1`);
  });

  it('lässt URLs ohne Query und ohne sensible Parameter unverändert', () => {
    expect(redactUrl('/health')).toBe('/health');
    expect(redactUrl('/toilets?page=2&limit=30&category=public')).toBe(
      '/toilets?page=2&limit=30&category=public',
    );
    expect(redactUrl('/search?q=bahnhof')).toBe('/search?q=bahnhof');
    expect(redactUrl('/x?')).toBe('/x?');
  });

  it('ignoriert Gross-/Kleinschreibung und Array-Schreibweise', () => {
    expect(redactUrl('/t?LAT=1&Lng=2&lat[]=3')).toBe(
      `/t?LAT=${REDACTED}&Lng=${REDACTED}&lat[]=${REDACTED}`,
    );
  });

  it('erkennt prozent-kodierte Parameternamen', () => {
    expect(redactUrl('/t?%6Cat=46.9')).toBe(`/t?%6Cat=${REDACTED}`);
  });

  it('erkennt einen Parameter ohne Wert', () => {
    expect(redactUrl('/t?lat&radius=5')).toBe(`/t?lat=${REDACTED}&radius=5`);
  });

  it('übersteht kaputte Prozent-Kodierung ohne Fehler', () => {
    expect(() => redactUrl('/t?%E0%A4%A=1&lat=1')).not.toThrow();
    expect(redactUrl('/t?%E0%A4%A=1&lat=1')).toContain(`lat=${REDACTED}`);
  });

  it('ist idempotent', () => {
    const once = redactUrl('/toilets?lng=7&lat=46&radius=1');
    expect(redactUrl(once)).toBe(once);
  });

  it('lässt den Pfad unangetastet, auch wenn er Zahlen enthält', () => {
    expect(redactUrl('/toilets/46.9481/details?lat=46.9')).toBe(
      `/toilets/46.9481/details?lat=${REDACTED}`,
    );
  });
});

describe('requestLogSerializer', () => {
  it('liefert dieselben Felder wie der Fastify-Standard, aber mit geschwärzter URL', () => {
    const out = requestLogSerializer({
      method: 'GET',
      url: '/toilets?lng=7.4&lat=46.9&radius=3000',
      hostname: 'api.klopilot.ch',
      ip: '172.19.0.2',
      headers: { 'accept-version': '1.0.0' },
      socket: { remotePort: 51234 },
    });
    expect(out).toEqual({
      method: 'GET',
      url: `/toilets?lng=${REDACTED}&lat=${REDACTED}&radius=3000`,
      version: '1.0.0',
      hostname: 'api.klopilot.ch',
      remoteAddress: '172.19.0.2',
      remotePort: 51234,
    });
    expect(JSON.stringify(out)).not.toMatch(/7\.4|46\.9/);
  });

  it('kommt mit fehlenden Feldern zurecht', () => {
    expect(() => requestLogSerializer({})).not.toThrow();
    expect(requestLogSerializer({ method: 'GET', url: '/health' }).url).toBe('/health');
  });
});
