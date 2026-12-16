# iKuck

iKuck suggerisce ricette semplici usando gli ingredienti presenti in dispensa. Puoi usarlo come ospite, senza account e anche offline: la dispensa resta sul dispositivo. Se registri un account, verifichi l’email e accedi, puoi importare esplicitamente la dispensa e sincronizzarla tra i tuoi dispositivi.

## Interfaccia PWA

Sous Chef è l’unica interfaccia della PWA: la pagina iniziale (`/`) ospita Chef e la navigazione principale offre Dispensa, Spesa, Chef, Piano e Ricette. La ricerca con gli ingredienti resta disponibile su `/cucina`. Non occorre alcun flag di attivazione; la precedente variabile `VITE_SOUS_CHEF` è stata rimossa e non ha più effetto. Le funzioni locali restano disponibili offline; le richieste AI richiedono i relativi prerequisiti.

## Come funziona

1. Inserisci gli alimenti presenti, separandoli con una virgola o premendo Invio.
2. Conferma gli ingredienti base che tieni normalmente in casa.
3. Se non sai cosa aggiungere, usa i cinque suggerimenti della dispensa: puoi cambiarli tutti con `Cambia tutti i suggerimenti` oppure sostituirne uno solo con il pulsante di aggiornamento accanto all'ingrediente.
4. Richiedi fino a sei proposte dal catalogo incluso di 20 ricette.
5. Se vuoi, includi anche ricette per cui manca un solo ingrediente facile da reperire.
6. Dopo la prima ricerca, le modifiche alla dispensa e alle preferenze aggiornano automaticamente le proposte locali; `Altre idee` cambia la varietà senza una nuova richiesta.
7. Apri la lista della spesa per aggiungere elementi manualmente o i mancanti di una ricetta.
8. Dalla ricetta puoi segnare la preparazione, salvarla tra i preferiti, assegnare da 1 a 5 stelle e aggiungere una nota privata.
9. Se hai un account verificato, puoi attivare il consenso e chiedere una ricetta AI privata usando la dispensa e i filtri alimentari correnti.

Il catalogo copre carne, pesce, uova, legumi e verdure. Ogni proposta indica chiaramente se è già realizzabile o quale unico ingrediente manca.

## Avvio locale

```bash
cd frontend
npm install
npm run dev
```

### Backend e servizi locali

Per sviluppare la sola API, con PostgreSQL e Redis disponibili sulla macchina:

```bash
cd backend
npm install
npm run dev
```

In sviluppo locale `NODE_ENV=development` verifica automaticamente i nuovi account, così il login email/password funziona anche senza configurare un provider email o un dominio. In produzione la verifica email resta obbligatoria per i flussi email/password e richiede SMTP diretto (ADR-001): `SMTP_HOST` ed `EMAIL_FROM` insieme, `SMTP_PORT` (default `587`; `465` usa TLS implicito, le altre porte STARTTLS obbligatorio), `SMTP_USER`/`SMTP_PASS` entrambi presenti o entrambi assenti, `SMTP_TIMEOUT_MS` (default `10000`). Senza una configurazione SMTP completa l'API in produzione si avvia comunque (con un warning esplicito nei log) e gli usi guest e il login Google restano disponibili, ma registrazione, re-invio verifica e reset password rispondono `503 provider_unavailable`: dettagli e checklist in [production readiness](docs/production-readiness.md#emailsmtp-comportamento-e-checklist-post-deploy).

Il frontend inoltra automaticamente le richieste `/v1/*` al backend locale su `http://127.0.0.1:3000`; apri quindi l'app all'origine mostrata da Vite, normalmente `http://localhost:5173`.

Per avviare la piattaforma completa in container, incluse le migrazioni iniziali:

```bash
docker compose -f compose.dev.yml up --build
```

### Accesso con Google

Il login Google usa Google Identity Services solo per autenticare l'utente; la sessione iKuck resta un cookie HttpOnly gestito dal backend. Il backend verifica l'ID token Google e non salva token Google o credenziali nel browser.

Per abilitarlo in locale:

1. Crea un OAuth Client ID di tipo Web application in Google Cloud.
2. Aggiungi `http://localhost:5173` e l'origine usata dall'app tra le origini JavaScript autorizzate.
3. Copia il client ID in `backend/.env` come `GOOGLE_CLIENT_ID` e in `frontend/.env` come `VITE_GOOGLE_CLIENT_ID`.
4. Riavvia backend e frontend.

In produzione usa il client ID del progetto production, il dominio HTTPS reale e una homepage pubblica con privacy policy. Un account email/password già esistente può collegare Google dal profilo, usando lo stesso indirizzo email verificato.

L’API risponde a [http://127.0.0.1:3000/healthz](http://127.0.0.1:3000/healthz). PostgreSQL e Redis restano accessibili esclusivamente agli altri container.

## Verifica

Per eseguire il gate minimo frontend/backend dalla root, installa prima le dipendenze nelle due directory e lancia:

```powershell
npm ci --prefix frontend
npm ci --prefix backend
npm run verify
```

Il verificatore esegue lint, unit test e build in ordine; aggiungi `-Coverage`, `-E2E` o `-Integration` a `scripts/verify-repository.ps1` per attivare esplicitamente coverage, E2E offline o integrazioni usa-e-getta. Le integrazioni richiedono entrambe `INTEGRATION_DATABASE_URL` e `INTEGRATION_REDIS_URL` e falliscono se non sono configurate.

```bash
cd frontend
npm test
npm run test:coverage
npm run lint
npm run build
npm run test:e2e
```

`npm run test:e2e` avvia una build locale e una suite offline deterministica: tutte le richieste `/v1/**` previste sono stub espliciti e una richiesta API non prevista fa fallire il test. Non è necessario avviare il backend e il log della suite non deve contenere `ECONNREFUSED`.

`npm run test:e2e:live` è una suite separata e fail-fast: richiede `E2E_BASE_URL` e verifica `/healthz` prima di eseguire il flusso register, verify, login, sync e logout contro uno stack già avviato. Per uno stack disposable locale:

```powershell
docker compose -f compose.dev.yml up -d --build
cd frontend
$env:E2E_BASE_URL = 'http://localhost:5173'
$env:E2E_API_URL = 'http://localhost:3000'
npm run dev -- --host localhost
```

In un secondo terminale, dalla directory `frontend`, esegui `npm run test:e2e:live`. Lo stack development verifica automaticamente il nuovo account; per testare il percorso email reale in un ambiente production-like, configura il provider email e valorizza `E2E_VERIFICATION_TOKEN` con il token ricevuto per l’account creato dal test. Un token mancante non viene trattato come skip: il test usa esplicitamente il comportamento auto-verificato dello stack development.

I test d’integrazione API richiedono invece servizi dedicati configurati con `INTEGRATION_DATABASE_URL` e `INTEGRATION_REDIS_URL`; senza queste variabili vengono saltati intenzionalmente.

La CI riproducibile è definita in `.github/workflows/ci.yml`: il job frontend esegue lint, unit test, build ed E2E offline; il job backend usa PostgreSQL e Redis disposable, esegue unit/integration test, build e audit delle sole dipendenze runtime. Le action GitHub sono pinnate a commit SHA e i job non richiedono secret per i test ordinari.

## Operazioni VPS

La configurazione di produzione è in `deploy/docker-compose.production.yml` e usa Caddy per HTTPS, frontend statico e proxy esclusivamente verso `/v1/*`.

Il contratto delle variabili, la procedura di validazione, il deploy, il backup, il ripristino e il rollback sono raccolti nella guida [production readiness](docs/production-readiness.md). Prima di avviare una release esegui:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/validate-production-config.ps1 -EnvFile deploy/.env
docker compose --env-file deploy/.env -f deploy/docker-compose.production.yml config
```

`TRUST_PROXY` indica i soli proxy fidati (IP o CIDR) da cui l'API accetta l'IP client in `X-Forwarded-For` per i rate-limit auth: nei Compose production/standalone il default è l'IP fisso di Caddy sulla rete `edge`, un'eventuale ulteriore proxy fidato davanti a Caddy va aggiunto alla lista, e valori wildcard/`/0` o assenti in production bloccano l'avvio. Attenzione in aggiornamento: se `TRUST_PROXY` è già impostato nel file env di deploy, quel valore sostituisce il default Compose e deve includere `172.30.95.10` (più eventuali hop fidati davanti a Caddy); con un ulteriore proxy davanti a Caddy serve anche `trusted_proxies` lato Caddy, altrimenti l'API vede l'IP del proxy esterno per tutti i client. Dettagli e nota di aggiornamento nella [guida production readiness](docs/production-readiness.md#trust_proxy-nei-deployment-esistenti).

Le variabili email `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` e `SMTP_TIMEOUT_MS` sono opzionali nel senso che l'app si avvia anche senza, ma i flussi email/password richiedono `SMTP_HOST` + `EMAIL_FROM` (con `SMTP_USER`/`SMTP_PASS` entrambi presenti o entrambi assenti); `OPENAI_API_KEY` è opzionale: ogni provider resta disabilitato finché non sono configurate le credenziali richieste, con l'eccezione documentata dei flussi email in produzione senza SMTP (`503 provider_unavailable`, warning all'avvio). `GOOGLE_CLIENT_ID` è un identificativo pubblico ma deve comunque essere valorizzato solo nell'env locale del deployment o nel secret manager, mai insieme a chiavi provider o password nel repository.

Per una prova standalone su un mini PC Linux nella rete locale, usa la guida [deploy standalone su mini PC](docs/standalone-mini-pc.md) e la composizione `deploy/docker-compose.standalone.yml`. L’accesso avviene via HTTP su `http://IP_DEL_MINI_PC:8080`, senza esporre direttamente API, PostgreSQL o Redis.

1. Copia `deploy/.env.example` in un file `.env` nella directory `deploy` sul VPS e sostituisci tutti i valori di esempio con segreti univoci.
2. Avvia la piattaforma da `deploy` con `docker compose -f docker-compose.production.yml up -d --build`.
3. Le migrazioni vengono eseguite dall’API prima dell’avvio del server. Per eseguirle manualmente: `docker compose -f docker-compose.production.yml exec api node dist/db/migrate.js`.

Per creare un backup PostgreSQL in formato compresso, imposta `COMPOSE_FILE`, `POSTGRES_DB`, `POSTGRES_USER` e `BACKUP_DIR`, poi esegui `sh deploy/backup-postgres.sh`. Per ripristinare un archivio, imposta anche `ARCHIVE_PATH` ed esegui `sh deploy/restore-postgres.sh`. Il ripristino è distruttivo: usa `pg_restore --clean --if-exists` e deve essere eseguito solo con un archivio verificato.

Le chiavi dei provider esterni non devono mai essere inserite nel frontend, nei file committati o nei log.

Le sessioni usano un cookie volutamente non persistente: chiudere il browser richiede un nuovo accesso. Se il browser resta aperto, la sessione viene comunque rifiutata dal backend dopo la sua scadenza server-side.

## Versione PWA

La versione applicativa della PWA è quella in `frontend/package.json`. Il progetto segue il versionamento semantico: si parte da `1.0.0`, si incrementa la versione minor (`1.1.0`, `1.2.0`, …) per nuove feature compatibili e la patch (`1.0.1`, `1.0.2`, …) per bugfix compatibili; una major viene riservata alle modifiche incompatibili. Ogni build pubblica anche `/version.json` con versione e identificativo della build; `VITE_BUILD_ID` può essere impostato al commit CI o al tag di release e, se assente, viene rilevato dal repository Git quando disponibile. `version.json` è incluso nel precache Workbox, così un nuovo identificativo forza l’aggiornamento controllato del service worker; l’app mantiene il prompt di aggiornamento prima di attivare la nuova shell.

Per una build riproducibile di release:

```sh
cd frontend
VITE_BUILD_ID=$(git rev-parse --short=12 HEAD) npm run build
```

In Docker il valore viene passato come build argument tramite `VITE_BUILD_ID` nei compose standalone e production.

## Audit e piani di risanamento

L'audit tecnico datato è in [docs/audits/2026-09-14-repository-audit.md](docs/audits/2026-09-14-repository-audit.md). Lo stato corrente, l'ordine dei piani, i tag e le prove sono mantenuti nell'[indice del piano di risanamento](docs/superpowers/plans/2026-09-14-remediation-index.md). Le prove locali, disposable e production sono separate nella [guida production readiness](docs/production-readiness.md); ciò che non è stato eseguito resta esplicitamente non verificato.

### Stato consolidato

I piani di risanamento 1–7 sono integrati localmente su `main`. I checkpoint restano disponibili nei tag `plan-1-complete`, `plan-2-complete`, `plan-3-complete`, `plan-4-complete`, `plan-5-complete`, `plan-6-complete` e `plan-7-complete`.

In sintesi, il percorso copre isolamento account e sincronizzazione, integrità dell'autenticazione, resilienza API/provider, navigazione e UX, PWA e accessibilità, dipendenze/CI/documentazione, hardening del deployment e procedure di backup/ripristino. Le verifiche locali e disposable sono documentate; provider reali, HTTPS pubblico, VPS reale e prove di recupero da guasti di produzione restano da eseguire nell'ambiente target.

### Conflitti di sincronizzazione

La sincronizzazione applica un last-write-wins per entità: non viene eseguito alcun merge campo per campo. Il timestamp del client è accettato finché non supera di oltre cinque minuti l’orologio del server; in quel caso il backend usa l’ora server come timestamp effettivo e registra solo un warning generico, senza payload, token o identificativi privati. La soglia è configurabile in secondi tramite `SYNC_MAX_CLIENT_CLOCK_SKEW_SECONDS`.

Quando più dispositivi hanno lo stesso timestamp effettivo, il conflitto viene risolto usando l’istante di ricezione server, poi `deviceId` e infine `mutationId`, così il risultato è deterministico. Una mutation scartata non modifica l’entità già salvata.

## Dati

La dispensa ospite è salvata in IndexedDB nel database locale `ikuck-local-v2`; le versioni precedenti con le chiavi `ikuck-pantry-v1` o `iricetto-pantry-v1` vengono migrate automaticamente. Le modifiche dell’ospite possono restare in una coda locale, ma non vengono mai inviate senza un account verificato. L’importazione verso un account è sempre un’azione esplicita dalla pagina Profilo. Password, cookie di sessione e token non vengono salvati nel browser. Disinstallare l’app o cancellare i dati del sito elimina la dispensa locale.

Ogni ingrediente può avere più lotti. Per ogni lotto puoi indicare opzionalmente quantità, unità (`g`, `kg`, `ml`, `l`, `piece` o `pack`) e data di scadenza; se lasci vuota la quantità, il lotto significa semplicemente “presente”. Le unità compatibili vengono aggregate nella dispensa, mentre quantità non confrontabili restano separate. Le ricette continuano a basarsi sulla presenza dell’ingrediente: quando la quantità nota potrebbe non bastare viene mostrato solo un avviso, senza escludere la ricetta. Le scadenze sono mostrate nell’app e non generano notifiche esterne.

La lista della spesa è salvata nello stesso database locale, funziona anche senza rete e distingue gli elementi da acquistare da quelli già acquistati. Puoi inserire un alimento o un prodotto libero, aggiungere quantità, unità e una nota, oppure usare il pulsante della pagina ricetta per inserire solo gli ingredienti non presenti. L’aggiunta è sempre esplicita e non consuma automaticamente la dispensa.

La sezione Attività conserva la cronologia delle ricette segnate come cucinate, senza sottrarre ingredienti dalla dispensa. Preferiti, valutazioni da una a cinque stelle e note private sono salvati localmente per gli ospiti e inclusi nell’importazione esplicita per gli account verificati; non vengono pubblicati nel catalogo delle ricette.

Dopo la prima richiesta esplicita, le proposte del catalogo vengono ricalcolate direttamente nel browser quando cambiano dispensa, lotti, ingredienti di base, dieta, cronologia o preferenze. Il comportamento resta disponibile offline e non invia dati a un servizio esterno; `Altre idee` modifica solo l’ordine delle proposte compatibili.

Le ricette AI sono opzionali, richiedono un account con email verificata e un consenso esplicito salvato sul server. Sono limitate a cinque tentativi di generazione al provider per giorno UTC per utente (`AI_GENERATION_DAILY_LIMIT`, valori accettati 1–1000; i retry di novità consumano quota come gli altri tentativi che raggiungono il provider, mentre i fallback locali senza provider restano gratuiti); al superamento il servizio risponde `429 ai_daily_limit_reached` senza ulteriori chiamate al provider e la quota si resetta a mezzanotte UTC. Con `AI_GENERATIONS_DISABLED=true` le generazioni sono rifiutate con `503 ai_generations_disabled`, senza chiamate al provider e senza rompere il resto dell’app; il kill-switch è globale e copre anche chef-chat e generazione immagini ricette (route e image-worker), senza toccare le quote giornaliere separate di ciascun percorso (chef-chat e `RECIPE_IMAGE_DAILY_LIMIT` restano invariati); valori di configurazione non validi bloccano l’avvio. Restano private dell’account e rispettano i filtri dieta/allergeni attivi; la revoca del consenso nasconde la generazione ma non elimina le ricette già salvate. Senza `OPENAI_API_KEY` il provider AI resta disabilitato. La chiave OpenAI resta esclusivamente nel backend e non viene mai salvata nel browser o nei log.

Non esiste un runner automatico di smoke test email/SMTP nel repository e gli smoke test reali dei provider non fanno parte della suite ordinaria: per l'email SMTP la verifica è la checklist manuale post-deploy in [production readiness](docs/production-readiness.md#emailsmtp-comportamento-e-checklist-post-deploy), da eseguire con un account e un indirizzo usa-e-getta. I test PostgreSQL/Redis richiedono `INTEGRATION_DATABASE_URL` e `INTEGRATION_REDIS_URL`; senza queste variabili vengono saltati. Le stime nutrizionali del catalogo sono statiche e locali: non è disponibile un servizio di calcolo nutrizionale remoto.

### Notifiche push

Il Profilo consente agli account verificati di attivare su ciascun dispositivo il promemoria del venerdì per completare il piano della settimana successiva. Il servizio è disabilitato per default: configurazione VAPID, worker, limiti e verifiche sono descritti in [docs/push-notifications.md](docs/push-notifications.md).
