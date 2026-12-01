# Infrastruktur (Stand 1. Dezember 2026)

klopilot.ch läuft seit dem 30./31. November 2026 auf einem **gemeinsamen Infomaniak Cloud-Server** zusammen mit einjob.ch und weckmichauf.ch. Der frühere eigene VPS Lite (`179.237.68.9`) ist ersetzt und wird nach einer Beobachtungsphase gekündigt.

> Verbindlich ist dieses Dokument. Ältere Angaben zu "VPS Lite", Ubuntu 24.04 oder `/opt/klopilot/data/...` in anderen Dokumenten sind überholt.

## Server

| Merkmal            | Wert                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Anbieter / Produkt | Infomaniak Network SA, Cloud-Server (Schweiz)                                                                                           |
| Ressourcen         | 4 vCPU, 12 GB RAM, 19 GB Systemplatte + 250 GB Datenvolumen (`/mnt/data`)                                                               |
| OS                 | Ubuntu 26.04 LTS, automatische Sicherheitsupdates, SSH nur mit Schlüssel                                                                |
| Öffentliche IP     | `200.234.73.27` (IPv4), IPv6 `2001:1600:18:20f::122`                                                                                    |
| Firewall           | ufw + Infomaniak Security Group: 22, 80, 443, 3478/5349 (TURN für weckmichauf), UDP 49152–65535                                         |
| Docker             | 29.x mit Compose 5; Docker-Daten und Container-Images liegen auf `/mnt/data` (`/mnt/data/docker`, `/var/lib/containerd` per Bind-Mount) |

Ressourcen im Betrieb (Messung 1.12.2026): alle drei Systeme zusammen rund 2 GB RAM, Load unter 0.6.

## Pfade auf dem Server

| Was                  | Pfad                                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Stack klopilot       | `/mnt/data/apps/klopilot` (Symlink `/opt/klopilot`, damit `deploy.sh` und die Action weiter funktionieren)                                       |
| Compose und Umgebung | `docker-compose.prod.yml`, `.env.prod` (Rechte 600), `deploy.sh` im Stack-Verzeichnis                                                            |
| Volumes              | Docker-Named-Volumes unter `/mnt/data/docker/volumes/klopilot_*` (`postgres_data`, `redis_data`, `minio_data`, `meili_data`, `uptime_kuma_data`) |
| Traefik              | `/mnt/data/apps/traefik` (`traefik.yml`, `dynamic/`, `letsencrypt/acme.json`)                                                                    |
| Backups              | `/mnt/data/backups`                                                                                                                              |

Abweichungen zum Compose im Repository (nur auf dem Server):

- `TAG` in `.env.prod` ist auf einen festen `sha-…`-Tag gesetzt. Beim Deploy überschreibt ihn die Action.
- Der Healthcheck von Uptime Kuma nutzt `node extra/healthcheck.js` statt `wget` (das Image enthält kein `wget`).
- Das Image `minio/mc` für `minio-init` ist nicht vorhanden. Der Bucket `klopilot-media` existiert bereits, der Schritt wird mit `|| true` übersprungen.

## Reverse Proxy, TLS, DNS

- **Traefik v3** ist der gemeinsame Eintrittspunkt für alle drei Systeme (Docker-Netz `traefik`, Resolver `letsencrypt`, HTTP-01).
- **DNS bei Cloudflare** (Free-Plan, Nameserver `jay`/`raphaela.ns.cloudflare.com`). SSL/TLS-Modus **Full (strict)**.

| Name                                                                                                | Typ                                       | Proxy                                        |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------- |
| `@`, `www`, `api`, `status`, `minio`                                                                | A (`200.234.73.27`) und AAAA (`@`, `www`) | proxied                                      |
| `minio-api`                                                                                         | A                                         | DNS only (Foto-Auslieferung, grosse Dateien) |
| MX `mail.infomaniak.com`, SPF `include:spf.infomaniak.ch`, DMARC, CAA, NS `_domainkey` (Infomaniak) | –                                         | DNS only                                     |

Mail (Magic Link) läuft unverändert über `mail.infomaniak.com:587`. Die Unterzone `_domainkey` ist an die Infomaniak-Nameserver delegiert.

## Deployment

`deploy.yml` startet nach erfolgreicher CI auf `main` (oder manuell über `workflow_dispatch` mit Tag) und verbindet sich per SSH:

- Secrets (Repository und Environment `production`): `SSH_HOST` (`200.234.73.27`), `SSH_USER` (`ubuntu`), `SSH_PRIVATE_KEY` (dedizierter Deploy-Schlüssel `github-deploy@4cpa-new`), `SSH_PORT`.
- Auf dem Server läuft `/opt/klopilot/deploy.sh`: GHCR-Anmeldung, `pull api web`, Infrastruktur starten, Prisma-Migrationen, API und Web neu starten, Health-Check.
- GHCR-Anmeldung: Mit dem Pull Request "ghcr-login mit github_token" nutzt der Workflow das `GITHUB_TOKEN` des Laufs. Das frühere Secret `GHCR_TOKEN` (persönliches Token) war abgelaufen und ist dann nicht mehr nötig. Voraussetzung: Die Pakete `klopilot-api` und `klopilot-web` erlauben dem Repository Lesezugriff (Package settings → Manage Actions access).

Rollback: `workflow_dispatch` mit dem vorherigen Image-Tag.

## Backup und Wiederherstellung

Ein Skript für alle drei Systeme: `/usr/local/bin/backup-all.sh`, Cron `/etc/cron.d/backup-all`, täglich 02:30.

- Enthält: `pg_dump` der klopilot-Datenbank (custom format), Volumes `minio_data`, `meili_data`, `uptime_kuma_data`, Konfigurationen (`.env.prod`, Compose, Traefik).
- Ablage: `/mnt/data/backups/daily/<Datum>/`, 14 Tage lokal.
- Extern: Spiegelung nach Infomaniak **Swiss Backup** (200 GB), clientseitig verschlüsselt mit `rclone crypt` (Remote `swissbackup-crypt:daily`). Die Schlüssel liegen in `/root/.backup-crypt-pass` und `/root/.backup-crypt-salt` und **müssen zusätzlich im Passwortmanager liegen**. Ohne sie sind die Backups bei Serververlust nicht lesbar.

Datenbank wiederherstellen:

```bash
cd /opt/klopilot
docker compose -f docker-compose.prod.yml --env-file .env.prod stop api web
docker cp /mnt/data/backups/daily/<Datum>/klopilot-db.dump klopilot-postgres:/tmp/k.dump
docker exec klopilot-postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --clean --if-exists /tmp/k.dump; rm /tmp/k.dump'
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d api web
```

Die Meldung `cannot drop extension postgis` beim Restore ist harmlos.

Volumes (MinIO, Meilisearch, Kuma): Container stoppen, `klopilot-volumes.tgz` in `/mnt/data/docker/volumes/` entpacken (enthält die Ordner `klopilot_*_data/_data`), Container starten.

## Monitoring

Uptime Kuma (`https://status.klopilot.ch`) überwacht die öffentlichen URLs. Zusätzlich empfohlen: ein externer Check ausserhalb des Servers.

## Offene Punkte

- Erster Deploy über die Pipeline mit dem neuen Server (nach Merge des Workflow-Fixes).
- Alte Server nach 7–14 Tagen Beobachtung kündigen.
