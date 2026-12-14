# Condivisione della casa — scope e import account

Questo documento descrive il contratto applicativo corrente per la condivisione della casa. Per gli status e gli errori HTTP versionati del sync, vedi [API v1](api/v1.md) e la [nota di migrazione 400→409](migrations/sync-scope-invalid-http-409.md).

## Matrice degli scope

### Casa — sincronizzati e condivisi con tutti i membri

- `pantry_item`
- `pantry_lot`
- `staple_preference`
- `shopping_list_item`
- `cook_event`
- `recipe_preference`
- `diet_profile`
- `generated_recipe`
- `dinner_entry`
- `saved_recipe`

`diet_profile` è un unico profilo della casa: l'import conserva l'unione degli allergeni esclusi, la dieta più restrittiva e i vincoli nutrizionali più cautelativi. Le ricette generate diventano dati condivisi soltanto con il salvataggio esplicito.

### Account — personali

- `ai_consent`
- identità e profilo account;
- autenticazione, sessioni, credenziali;
- bozze e anteprime AI non salvate.

### Guest

I dati guest sono dati locali del dispositivo, non prova di proprietà dell'account o della casa. L'import guest resta esplicito; per la dispensa usa il merge semantico e conserva i dati locali finché il server non conferma l'operazione.

## Import della coda account pendente

Una mutazione offline creata prima dell'ingresso in casa conserva il suo scope originario `account:<userId>`. Non viene ricollocata nella coda `house:<houseId>` e non viene inviata come normale upsert house-scoped: il replay LWW diretto potrebbe sovrascrivere restrizioni del profilo o sostituire un lotto appartenente a un altro membro.

Il client invia batch di massimo 100 mutazioni condivise a `POST /v1/house/account-queue/import`. La route richiede stessa origine, sessione verificata, CSRF valido, membership attuale e scope esatto `account:<session.userId>`; rifiuta entità personali, scope di un altro account e richieste senza una casa attiva. La route non autorizza il client a scegliere la casa.

Il repository, nella stessa transazione PostgreSQL:

1. valida e registra le mutazioni pendenti nello scope account originale;
2. applica la migrazione semantica di tutti i dati funzionali eleggibili;
3. trasferisce o risolve i conflitti house-side e rimuove le sorgenti account solo dopo la risoluzione;
4. commit del batch oppure rollback completo in caso di errore.

Una risposta `204` è l'acknowledgement: soltanto allora il client elimina dalla coda account le mutazioni del batch. Se la richiesta fallisce o la risposta si perde, il client conserva la coda e riprova; ricevute mutation e marker semantici rendono sicuro il replay. Il consenso AI resta account-scoped.

`/v1/sync` mantiene il confine di sicurezza ordinario: dopo l'ingresso in casa una mutazione funzionale con scope account stale è rifiutata dal repository/route; non viene rimappata silenziosamente alla casa. Il solo percorso ammesso per la coda già esistente è l'import autenticato sopra.

## Lotti della dispensa: collisioni, revisioni e delete

Gli ID dei lotti sono locali alla sorgente. Membri e dispositivi diversi possono usare lo stesso ID. Prima del merge le collisioni sono re-keyed, poi i lotti semanticamente equivalenti vengono aggregati; non si usa l'ID grezzo come identità globale della casa.

I marker di deduplica sono namespaced per account e sorgente, così un marker di un altro membro sullo stesso dispositivo non nasconde una quantità distinta. Per un lotto account già migrato, un marker stabile per account e ID del lotto conserva la revisione sorgente anche se una revisione successiva arriva da un altro dispositivo. Una revisione sostituisce soltanto il precedente contributo di quella sorgente; un delete rimuove quel contributo e conserva quelli degli altri membri. I retry non sommano di nuovo il medesimo lotto.

I confronti delle revisioni usano tempi come istanti e l'ordinamento deterministico della mutazione; non il confronto lessicografico delle stringhe ISO.

## Autorizzazione

La membership attuale viene risolta lato server per ogni lettura e scrittura e ricontrollata sotto il lock della casa. `houseId` fornito dal client non è prova di appartenenza. Tutti i membri possono creare, aggiornare ed eliminare record funzionali della casa; `authorId` è solo attribuzione, mai ACL.

## Inviti alla casa (fase 2)

L'aggiunta diretta di una persona esistente resta bloccata in fase 1 (`409 house_invite_required` su `POST /v1/house/members`): nessuna membership nasce senza consenso esplicito dell'interessato. Il percorso ammesso è il flusso inviti:

- Un admin crea un invito per email normalizzata (trim + lowercase) con `POST /v1/house/invites`. Se l'email è già membro della casa risponde `409 house_user_already_member`; se appartiene a un'altra casa `409 house_user_already_in_house`. Un duplicato pending per stessa casa/email viene riutilizzato in modo idempotente. Un invito a un'email non ancora registrata resta pending e diventa accettabile dopo registrazione e verifica dell'email.
- Gli inviti vivono nella tabella `house_invites` con stato `pending/accepted/declined/expired/revoked`, scadenza 7 giorni e audit di transizione (`responded_at`, `responded_by_user_id`, invitante). Non vengono emessi link pubblici né token e non viene inviata email SMTP: l'invitato vede gli inviti in arrivo in app (`GET /v1/house/invites/incoming`).
- Solo l'utente autenticato proprietario dell'email invitata, con email verificata, può rispondere (`POST /v1/house/invites/:id/respond`). A un altro account l'invito appare inesistente (`404 house_invite_not_found`). Creazione e risposte sono rate-limited (`houseInvite`, `houseInviteRespond`).
- All'accettazione, nella stessa transazione PostgreSQL con lock su casa e invito, vengono create membership `member` e stato `accepted`; solo dopo il service applica la migrazione esistente dei dati funzionali condivisibili (`migrateUserSharedDataToHouse`), con marker pending retryabile da `GET /v1/house` come per la creazione della casa. Prima dell'accettazione non viene creata alcuna membership né migrato alcun dato. Doppia accettazione mentre si è ancora membri è idempotente; stati terminali (`accepted/declined/expired/revoked`) non sono riattivabili.
- Prima del pulsante di accettazione la UI dichiara in modo esplicito che accettando i dati personali condivisibili vengono migrati nella Casa e diventano visibili e modificabili dai membri; che all'uscita o alla rimozione non è prevista una copia di ritorno (i dati contribuiti restano nella Casa); e che l'accettazione è quindi di fatto irreversibile per i dati migrati. La copia di ritorno è fuori scope qui (follow-up separato).
- L'admin può revocare un invito pending (`DELETE /v1/house/invites/:id`); l'invitato può rifiutare. Gli elenchi pending (`GET /v1/house/invites` per gli admin, incoming per l'interessato) escludono gli inviti scaduti.
