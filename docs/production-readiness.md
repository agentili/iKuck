# Production readiness di iKuck

Questa guida è il runbook operativo per il deployment pubblico di iKuck. La composizione production usa Caddy per HTTPS, l'API Fastify, PostgreSQL e Redis su una rete Docker privata. Non inserire mai password, chiavi provider, token, backup o dati reali in Git.

## Contratto delle variabili

Copia `deploy/.env.example` in `deploy/.env` sul VPS e sostituisci tutti i placeholder.

| Variabile | Obbligatoria | Regola |
| --- | --- | --- |
| `APP_DOMAIN` | sì | hostname pubblico reale, senza `https://`, porta o path |
| `POSTGRES_DB` | sì | nome database |
| `POSTGRES_USER` | sì | utente database |
| `POSTGRES_PASSWORD` | sì | password nuova, senza caratteri riservati da URL (`@`, `:`, `/`, `?`, `#`) |
| `TRUST_PROXY` | no, default Compose | IP o CIDR dei soli proxy fidati che possono fornire l'IP client via `X-Forwarded-For`. Il Compose production/standalone fornisce di default l'IP fisso di Caddy sulla rete `edge`; in production l'avvio fallisce se il valore è assente o invalido. Lista separata da virgole se un ulteriore proxy fidato sta davanti a Caddy: vanno elencati tutti gli hop fidati. Mai `*`, `true` o un range `/0`: ogni client potrebbe falsificare il proprio IP e aggirare i rate-limit per IP. Se il valore è già impostato nel file env di deploy, sostituisce il default Compose: vedi la nota sui deployment esistenti sotto. |
| `GOOGLE_CLIENT_ID` | no | client ID Web per Google Identity Services |
| `RECIPE_PROVIDER` | no | `openai` (default) oppure `gemini` |
| `GEMINI_API_KEY` | no | abilita il provider ricette Gemini |
| `GEMINI_MODEL` | no | modello Gemini scelto nel piano disponibile |
| `SMTP_HOST` | con email | host SMTP; abilita l'invio email solo insieme a `EMAIL_FROM` |
| `SMTP_PORT` | no | default `587` (intervallo `1`-`65535`); `465` = TLS implicito, le altre porte richiedono STARTTLS |
| `SMTP_USER` | no | credenziale SMTP; da impostare solo insieme a `SMTP_PASS` (vedi sotto) |
| `SMTP_PASS` | no | password/secret SMTP; solo server, mai Git; da impostare solo insieme a `SMTP_USER` |
| `EMAIL_FROM` | con email | mittente: indirizzo semplice oppure forma `Nome <indirizzo>`; insieme a `SMTP_HOST` abilita l'invio |
| `SMTP_TIMEOUT_MS` | no | timeout SMTP in millisecondi (connessione, greeting, socket); default `10000`, valori accettati `100`-`120000` |
| `OPENAI_API_KEY` | no | abilita le ricette AI private |
| `OPENAI_MODEL` | no | modello OpenAI, default `gpt-5.5` |
| `RECIPE_IMAGES_ENABLED` | no | `false` per default; `true` abilita le immagini e richiede tutte le variabili seguenti |
| `RECIPE_IMAGE_PROVIDER` | no | `openai` o `gemini`; se vuota usa `RECIPE_PROVIDER` |
| `RECIPE_IMAGE_MODEL` | con immagini | modello compatibile con la generazione immagini del provider selezionato |
| `RECIPE_IMAGE_VISION_MODEL` | con immagini | modello multimodale compatibile con la valutazione delle foto |
| `RECIPE_IMAGE_DAILY_LIMIT` | no | limite di generazioni al giorno per utente e catalogo; default `5` |
| `PUSH_ENABLED` | no | `false` per default; `true` abilita le API push e richiede VAPID |
| `PUSH_VAPID_PUBLIC_KEY` | con push | chiave pubblica P-256 base64url |
| `PUSH_VAPID_PRIVATE_KEY` | con push | chiave privata VAPID; solo server, mai Git |
| `PUSH_VAPID_SUBJECT` | con push | contatto `mailto:` o URL HTTPS |

In assenza delle variabili provider, il provider corrispondente resta disabilitato e l'app deve continuare a funzionare per gli ospiti. Per l'email in production senza configurazione SMTP completa gli ospiti e il login Google funzionano, ma registrazione email/password, re-invio verifica e reset password rispondono `503 provider_unavailable` (l'API emette un warning esplicito all'avvio): vedi la sezione [Email/SMTP](#emailsmtp-comportamento-e-checklist-post-deploy) sotto. Non inserire normalmente `DATABASE_URL` o `REDIS_URL` nell'env production: Compose li costruisce con gli host privati `postgres` e `redis`. Se vengono presenti in un file operativo, il validator accetta solo quegli host.

### TRUST_PROXY nei deployment esistenti

Nota di aggiornamento per chi ha già `TRUST_PROXY` impostato nel file env di deploy: un valore già presente **sostituisce** il default Compose (`172.30.95.10`, IP fisso di Caddy sulla rete `edge`) invece di aggiungervisi. All'aggiornamento va quindi verificato che il valore esistente includa `172.30.95.10`, più eventuali ulteriori hop fidati davanti a Caddy in una lista separata da virgole (esempio generico: `TRUST_PROXY=172.30.95.10,203.0.113.10`).

Se l'IP edge manca, il fail-fast non scatta quando il valore è sintatticamente valido: la connessione da Caddy non è fidata, l'API ignora `X-Forwarded-For` e i rate-limit auth per IP tornano in silenzio a un unico contatore condiviso (l'IP di Caddy per tutti i client). Controllare il valore nel file env di deploy prima di riavviare o aggiornare lo stack.

Se un ulteriore proxy sta davanti a Caddy, aggiungerlo a `TRUST_PROXY` non basta: anche Caddy deve fidarsi di quel proxy (opzione `trusted_proxies` nella sua configurazione), perché la catena `X-Forwarded-For` del client arrivi all'API. Senza, l'API vede l'IP del proxy esterno per tutti i client. La configurazione di quel proxy esterno resta fuori scope da questa guida, ma questo requisito va tenuto presente prima di affidarsi ai rate-limit per IP in tale topologia.

## Email/SMTP: comportamento e checklist post-deploy

L'invio usa SMTP diretto (ADR-001, `backend/src/providers/smtp.ts`): non esiste alcun provider HTTP per l'email. Variabili residue di vecchi provider (ad esempio `RESEND_*`) presenti in un env operativo non hanno alcun effetto e vanno rimosse. I Compose production e standalone inoltrano all'API tutte e sei le variabili `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`, `SMTP_TIMEOUT_MS`; `compose.dev.yml` non le inoltra perché in `NODE_ENV=development` l'API auto-verifica i nuovi account e non invia mai email.

Configurazione minima per i flussi email/password: `SMTP_HOST` ed `EMAIL_FROM` entrambi impostati (`EMAIL_FROM` accetta un indirizzo semplice o la forma `Nome <indirizzo>`). `SMTP_USER` e `SMTP_PASS` vanno impostati insieme oppure lasciati entrambi vuoti (relay non autenticato): una sola delle due blocca l'avvio. `SMTP_PORT` fuori dall'intervallo `1`-`65535`, `SMTP_TIMEOUT_MS` fuori da `100`-`120000` e `EMAIL_FROM` malformato bloccano ugualmente l'avvio. TLS sempre obbligatorio: implicito sulla porta `465`, STARTTLS su ogni altra porta.

Comportamenti per ambiente:

- **`NODE_ENV=development`** (sviluppo locale, `compose.dev.yml`, standalone con il default `NODE_ENV=development`): la registrazione crea l'account già verificato e il login ripara un eventuale account non verificato; nessuna email viene inviata e SMTP non serve. Questo ambiente non valida la configurazione SMTP reale.
- **Production con SMTP completo**: la registrazione crea un account non verificato e un token di verifica valido 24 ore, invia il link `${APP_ORIGIN}/verify-email?token=...` e risponde `202` con `verification_required`. Il login prima della verifica risponde `403 email_not_verified`; la verifica consuma il token, il re-invio crea un nuovo token. La richiesta di reset password risponde sempre in modo generico (anche per email inesistenti); per un utente esistente invia il link `${APP_ORIGIN}/reset-password?token=...` valido 1 ora, e il reset completa consumando il token e revocando tutte le sessioni. Il login Google con email verificata da Google non richiede SMTP.
- **Production senza SMTP completo** (host o mittente assenti): l'API si avvia — gli ospiti e il login Google restano disponibili — ma all'avvio emette il warning esplicito `Email provider is not configured...` nei log dell'API. La registrazione crea prima account e token e poi tenta l'invio: la risposta è `503 provider_unavailable`, ma l'account non verificato esiste già (ripetere la registrazione con la stessa email risponde `409 email_already_registered`); dopo aver configurato SMTP, usare il re-invio verifica per ricevere un nuovo link. Lo stesso vale per il reset di un utente esistente (token creato, risposta `503`); per email inesistenti o già verificate re-invio e reset non inviano nulla e rispondono in modo generico. Le credenziali SMTP spaiate sono invece un errore di configurazione: l'avvio fallisce subito, e il validator le segnala prima del deploy.

Checklist di verifica post-deploy (non registrare valori SMTP, indirizzi, token o header nei report):

1. `scripts/validate-production-config.ps1` supera la verifica sull'env di deploy e `docker compose config` mostra le variabili SMTP inoltrate (redigere i valori in ogni output salvato).
2. Se l'email è prevista, i log di avvio dell'API non contengono il warning `Email provider is not configured...`.
3. Con un account e un indirizzo email usa-e-getta: registrazione, ricezione dell'email di verifica, click sul link e login riuscito.
4. Re-invio verifica e richiesta di reset password per lo stesso account usa-e-getta: link ricevuti, reset completato e sessione precedente revocata.
5. Nei log dell'API non compaiono token di verifica/reset, password o credenziali SMTP.

## Validazione prima del deploy

Da PowerShell nella root del repository:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/validate-production-config.ps1 -EnvFile deploy/.env
docker compose --env-file deploy/.env -f deploy/docker-compose.production.yml config
```

Il validator rifiuta valori mancanti o placeholder, domini non validi, password non sicure per la URL PostgreSQL, chiavi provider presenti nei file `.example` e URL database/Redis esterni alla rete privata Compose.

Per le immagini configurare anche la chiave del provider selezionato e seguire [il runbook immagini](recipe-images.md#activating-an-existing-deployment). Il worker immagini fa parte dello stack Compose standard e resta inattivo finché `RECIPE_IMAGES_ENABLED` è `false`. Non è necessario ricostruire il frontend per cambiare lo stato del servizio.

Per i promemoria del venerdì avviare anche il profilo Compose `push` e seguire [il runbook notifiche](push-notifications.md), incluse le prove su staging HTTPS.

## Header browser e CSP

Caddy applica `Content-Security-Policy` senza `unsafe-eval`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` e HSTS solo quando la richiesta usa HTTPS. La CSP consente esclusivamente l'origine dell'app, gli asset inline necessari al rendering corrente e Google Identity Services quando il client Google è configurato. Verifica lo stack avviato con:

```powershell
powershell -ExecutionPolicy Bypass -File deploy/security-headers.test.ps1 -BaseUrl https://app.example.test
```

Su standalone HTTP il test deve confermare che HSTS è assente; la validazione production HTTPS deve invece confermare la presenza di HSTS. Se login Google, PWA o asset vengono modificati, aggiorna la CSP e ripeti il test prima del deploy.

## Staging e produzione

Prima del deployment servono:

- VPS nell'UE con Docker Engine e Compose plugin;
- utente di deployment non root, aggiornamenti di sicurezza e sincronizzazione dell'orologio;
- DNS del dominio verso il VPS;
- firewall con SSH limitato alla rete operatore e solo TCP 80/443 pubblici;
- PostgreSQL, Redis e API non pubblicati sulla rete internet;
- volume persistente per PostgreSQL, Redis e certificati Caddy.

Per il cutover con migrazione `0020`, non eseguire `compose up` direttamente: l'API migra all'avvio. Prima verifica il backup, identifica progetto e database effettivi, ferma tutti i worker che condividono quel database e lascia sospesi i riavvii concorrenti. Compose può verificare solo i container del progetto selezionato sul Docker engine selezionato, non i worker di altri progetti/host o quelli avviati manualmente. Nel workflow Deploy approvato inserisci `compose_project`, scegli `cutover_target=upgrade` e conferma `all_db_workers_quiesced` solo dopo la verifica. `fresh` è riservato a un database verificato nuovo senza worker esistenti; un inventario upgrade vuoto o non verificabile blocca il deploy.

Per il deploy manuale approvato usa lo stesso gate `deploy/image-cutover.sh` dalla release compatibile con v2, seguendo il [runbook immagini](recipe-images.md#activating-an-existing-deployment). Il gate avvia API e worker con `RECIPE_IMAGES_ENABLED=false`, senza riscrivere l'env del server. Verifica health, migrazione e build coerenti con la funzione disabilitata prima dell'eventuale abilitazione separata e approvata.

Le immagini esterne di PostgreSQL, Redis, Node e Caddy sono pinnate a digest nel Compose/Dockerfile. I digest sono un dato di release e vanno aggiornati deliberatamente con `docker buildx imagetools inspect <image:tag>`, una verifica delle note di rilascio, il gate completo e un nuovo tag; non sostituire il digest con un tag mobile durante un hotfix.

I servizi hanno limiti espliciti di CPU, memoria e processi e rotazione `json-file` da 10 MiB per 5 file. I healthcheck di PostgreSQL, Redis e API sono prerequisiti per l'avvio dipendente; in staging verifica anche il comportamento di restart/OOM prima di usare limiti diversi in production. Il controllo operativo minimo è:

```powershell
docker compose --env-file deploy/.env -f deploy/docker-compose.production.yml ps
docker compose --env-file deploy/.env -f deploy/docker-compose.production.yml logs --since=15m api caddy postgres redis
docker system df
```

Un servizio unhealthy, un aumento degli errori HTTP 5xx, spazio database basso o un backup assente richiedono apertura dell'incidente, conservazione dei log e verifica dell'ultimo backup valido. Non cancellare volumi per ripristinare la salute: esegui il runbook di backup/restore e annota owner, timestamp UTC, digest e risultato. Alerting esterno, DNS, VPS, OOM/restart controllato e provider smoke restano non verificati finché non vengono eseguiti sull'ambiente autenticato.

Le migrazioni vengono eseguite dall'API prima dell'avvio del server. Se l'API non diventa healthy, controlla prima i log dell'API e lo stato health di PostgreSQL e Redis; non cancellare i volumi come tentativo di diagnosi.

Il cookie di sessione non ha `Max-Age` per scelta: resta valido solo fino alla chiusura del browser, mentre il record server-side ha comunque una scadenza massima di 30 giorni. La pulizia dei record scaduti è idempotente e va eseguita con frequenza settimanale, dopo un backup:

```powershell
docker compose --env-file deploy/.env -f deploy/docker-compose.production.yml exec -e DRY_RUN=true api node dist/db/cleanupExpiredAuth.js
docker compose --env-file deploy/.env -f deploy/docker-compose.production.yml exec api node dist/db/cleanupExpiredAuth.js
```

Usa prima `DRY_RUN=true` per registrare i conteggi, poi esegui la cancellazione reale. Il dry-run non modifica il database; la cancellazione non è reversibile senza il backup precedente.

## Backup, ripristino e rollback

Esegui un backup prima di migrazioni, modifiche ai provider o operazioni distruttive. Il percorso del backup deve essere fuori dal repository:

```bash
COMPOSE_PROJECT_NAME="$VERIFIED_PROJECT" \
COMPOSE_FILE=deploy/docker-compose.production.yml \
  BACKUP_DIR=/var/backups/ikuck \
  sh deploy/backup-postgres.sh
```

`backup-postgres.sh` scrive il dump in un file temporaneo nella stessa directory, verifica che non sia vuoto, esegue `pg_restore --list`, crea il file `.sha256` e pubblica archivio e checksum solo dopo la verifica. Applica la retention solo dopo un backup valido; imposta `BACKUP_RETENTION_COUNT` a un valore esplicito maggiore di zero. Verifica checksum e contenuto dell'archivio con gli strumenti PostgreSQL prima di considerarlo valido. Per un ripristino usa solo un archivio verificato e una destinazione isolata; il ripristino production è distruttivo e richiede una copia di sicurezza aggiuntiva:

```bash
COMPOSE_PROJECT_NAME="$VERIFIED_PROJECT" \
COMPOSE_FILE=deploy/docker-compose.production.yml \
  ARCHIVE_PATH=/var/backups/ikuck/ikuck-YYYYMMDDTHHMMSSZ.dump \
  sh deploy/restore-postgres.sh
```

Il restore richiede `RESTORE_TARGET` e una conferma esatta in `RESTORE_CONFIRM` (`RESTORE <target>`). Prima di modificare dati verifica checksum, estensione custom-format, versione degli strumenti PostgreSQL e spazio libero; `--dry-run` esegue solo il preflight. Nel percorso distruttivo crea automaticamente un nuovo backup, ferma l'API, esegue `pg_restore` in transazione singola, riavvia l'API e verifica health, migrazioni e la query sentinella `SELECT 1`. Dato che riavvia l'API, non usare il restore per aggirare il cutover con `0020`. Un errore lascia intatto l'archivio indicato e stampa di mantenere il backup per il recovery manuale.

Per il rollback delle immagini dopo la migrazione `0020`, ferma il worker e ricrea l'API compatibile con v2 con `RECIPE_IMAGES_ENABLED=false`. Non ripristinare API o worker precedenti a v2 e non riportare indietro lo schema, le quote o i marcatori di invio. Per il rollback di altri componenti, conserva il riferimento all'immagine precedente ed esegui un backup; la release di ripristino deve rispettare comunque il contratto v2.

## Provider e smoke test

Gli smoke test reali dei provider non fanno parte di `npm test` e per l'email SMTP non esiste un runner automatico nel repository: la verifica è la checklist manuale della sezione [Email/SMTP](#emailsmtp-comportamento-e-checklist-post-deploy), da eseguire con un account e un indirizzo email usa-e-getta. Non salvare nei report chiavi, token, link di verifica/reset, prompt o contenuti di ricette private. La nutrizione del catalogo resta una stima statica locale e non richiede provider o smoke test di rete.

Questa guida documenta il contratto e il deployment; la verifica contro servizi PostgreSQL/Redis usa-e-getta resta attività successiva del piano production readiness.

## Verifica browser production

Il profilo locale resta quello predefinito di `npm --prefix frontend run test:e2e`. Per un target remoto usare esclusivamente un URL HTTPS e selezionare il profilo production:

```powershell
$env:E2E_BASE_URL = 'https://app.example.test'
$env:E2E_PRODUCTION = 'true'
npm --prefix frontend run test:e2e:production
```

Il profilo remoto non avvia il server Vite locale. Senza `E2E_BASE_URL` e `E2E_PRODUCTION=true` i test production vengono saltati con un messaggio esplicito; non inserire mai credenziali nei file di configurazione. Per il controllo facoltativo dell'account verificato usa soltanto un account usa-e-getta tramite `E2E_TEST_EMAIL` e `E2E_TEST_PASSWORD`.

## Verifica PostgreSQL e Redis

I test di integrazione usano solo servizi usa-e-getta indicati da `INTEGRATION_DATABASE_URL` e `INTEGRATION_REDIS_URL`. Senza entrambe le variabili restano saltati e non toccano il database locale o production:

```powershell
$env:COMPOSE_PROJECT_NAME = 'ikuck-integration'
docker compose -f deploy/docker-compose.integration.yml up -d
$env:INTEGRATION_DATABASE_URL = 'postgres://integration:integration@127.0.0.1:55432/ikuck_integration'
$env:INTEGRATION_REDIS_URL = 'redis://127.0.0.1:56379'
npm --prefix backend run test:integration
docker compose -p ikuck-integration -f deploy/docker-compose.integration.yml down -v
```

La suite verifica migrazioni ripetibili, cookie di sessione, blocco prima della verifica email, sincronizzazione last-write-wins, rollback della transazione e reset della quota Redis al cambio di giorno UTC. Avviare e rimuovere i container con un nome di progetto dedicato e non riutilizzare mai le URL production.

### Rehearsal backup/restore disposable

La prova ripetibile di recovery usa `scripts/verify-backup-restore.ps1`. Crea un progetto Compose con porte usa-e-getta, carica tre fixture sintetiche non sensibili, crea un dump e checksum fuori dal repository, ricrea il database da zero, ripristina con `--dry-run` preflight e restore reale, quindi confronta solo conteggio e SHA-256 del fixture canonico. Il progetto, i container, il network e i volumi disposable vengono rimossi in `finally`; usa `-KeepArtifacts` solo per il debugging locale. L'esito registrato non include valori delle fixture, URL private o credenziali.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify-backup-restore.ps1
```

## Stato e criteri di rilascio

Una release pubblica non è pronta finché non sono verificati DNS, HTTPS, health API, migrazioni, persistenza dopo riavvio, backup e ripristino, sincronizzazione account, fallback dei provider disabilitati e smoke test dei provider esplicitamente abilitati. I risultati devono riportare commit/tag, timestamp UTC, digest immagini, checksum backup e motivi degli eventuali test saltati, senza dati sensibili.

## Evidenze verificate localmente

| Data | Commit/tag | Comando o ambiente | Risultato |
|---|---|---|---|
| 2026-09-15 | `64c7b2d` + `19167df` | `npm --prefix frontend run lint`, `npm --prefix frontend test -- --run`, `npm --prefix frontend run test:coverage`, `npm --prefix frontend run build`, `npm --prefix frontend run test:e2e` | Verificati: lint, 253 test unitari, coverage, build PWA, 40 test E2E passati e 2 skip production attesi. |
| 2026-09-15 | `19167df` | `npm --prefix backend run lint`, `npm --prefix backend test -- --run`, `npm --prefix backend run test:coverage`, `npm --prefix backend run build` | Verificati: lint, 127 test passati e 7 skip espliciti, coverage e build. |
| 2026-09-15 | `b05fb4a` + `a770487` | `npm run verify` dalla root | Verificato: orchestratore root completato con exit code 0; CI ispezionata staticamente, non eseguita da questo host. |
| 2026-09-15 | `64c7b2d` + `19167df` | `npm audit --omit=dev --json` in frontend e backend | Verificato: audit runtime senza vulnerabilità; l'audit completo backend conserva 4 advisory moderate dev-only nella toolchain Drizzle Kit e non è stato forzato. |

## Evidenze verificate su stack disposable

| Data | Commit/tag | Comando o ambiente | Risultato |
|---|---|---|---|
| 2026-09-15 | `plan-5-complete` (`8395a3c`) | Docker Compose standalone sulla LAN, `http://192.168.178.21:8080/` | Verificati: Caddy, API, PostgreSQL e Redis healthy; homepage e `/v1/auth/session` raggiungibili come checkpoint precedente. |
| 2026-09-15 | `bdb3ea6` | `powershell -ExecutionPolicy Bypass -File scripts/verify-backup-restore.ps1` con progetto Compose e fixture sintetiche usa-e-getta | Verificati: dry-run preflight, backup, ricreazione del database, restore, query sentinella, count `3`, hash fixture uguale, archivio `1791` byte e durata `26.4` secondi; l'output non contiene dati fixture. |
| 2026-09-15 | — | PostgreSQL/Redis integration senza URL usa-e-getta | Non verificato in questo checkpoint; senza `INTEGRATION_DATABASE_URL` e `INTEGRATION_REDIS_URL` i test restano intenzionalmente non verificati, mai “passed”. |

## Evidenze verificate su staging LAN

| Data | Commit/tag | Comando o ambiente | Risultato |
|---|---|---|---|
| 2026-09-15 | `e4e193d` + `c826d36` | Docker Compose standalone pinnato, `http://192.168.178.21:8080/`, `security-headers.test.ps1`, `docker inspect` API | Verificati: stack healthy, homepage `200`, `/v1/auth/session` `200`, CSP senza `unsafe-eval`, HSTS assente su HTTP, API `USER=ikuck`, root read-only e `CAPDROP=ALL`. OOM/restart controllato e HTTPS pubblico non verificati. |

## Evidenze verificate in produzione

| Data | Commit/tag | Comando o ambiente | Risultato |
|---|---|---|---|
| 2026-09-15 | — | VPS autenticato, dominio HTTPS reale, DNS, provider smoke test | Non verificato: nessun accesso production, credenziale, dominio o provider reale è stato usato. |
