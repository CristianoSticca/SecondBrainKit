# Guida

Tre livelli. Ognuno funziona da solo: fermati dove il second brain ti è già utile.

| Livello | Cosa ottieni | Cosa serve | Tempo (stima) |
| --- | --- | --- | --- |
| [Base](#base) | Un vault che i tuoi agenti leggono e aggiornano da soli; task nel vault | Obsidian, un agente | 15 minuti |
| [Intermedio](#intermedio) | Meeting e memo vocali diventano note e task; briefing del mattino e della sera; task in LiberaMente | Un registratore o Google Meet, connettori, attività pianificate | 1 ora |
| [Avanzato](#avanzato) | Il vault dal telefono a computer spento; più agenti con le stesse regole | Account GitHub e Cloudflare | Mezza giornata |

---

## Base

### 1. Installa

```sh
npx create-second-brain
```

Copia il kit in `./second-brain-kit` e lancia il setup (servono Node.js 18+ e Python 3.9+). I comandi successivi si danno da quella cartella: `cd second-brain-kit`, poi `./brain status`. Senza Node:

```sh
git clone https://github.com/CristianoSticca/SecondBrainKit.git
cd SecondBrainKit
./brain setup
```

Rispondi alle domande. Per iniziare: un nome qualsiasi o nessuno, una cartella nuova per il vault, task "In the vault", nessuna registrazione, routine a piacere. Il comando crea il vault, ci scrive `_kit/INSTRUCTIONS.md` e i file `CLAUDE.md` e `AGENTS.md` che portano gli agenti alle istruzioni.

Le domande del setup sono in inglese; la lingua delle risposte e delle note è quella che scegli tu (per esempio `Italian`).

### Prova prima in Docker

Vuoi provare il setup senza installare niente sul computer? Con [Docker Desktop](https://www.docker.com/products/docker-desktop/) aperto, lancia:

```sh
docker run -it --rm -v sbk-test:/root -w /root node:22 npx -y create-second-brain
```

L'immagine `node:22` ha già Node.js e Python. Il kit e il vault (`/root/SecondBrain`) stanno in un volume Docker chiamato `sbk-test`, quindi sul computer non viene scritto niente. Dentro il container i link vengono mostrati invece che aperti, e non ci sono Obsidian né Claude Desktop: è una prova della CLI e dei passi guidati. Per riprendere più tardi, o provare un altro comando:

```sh
docker run -it --rm -v sbk-test:/root -w /root/second-brain-kit node:22 ./brain next
docker run -it --rm -v sbk-test:/root -w /root/second-brain-kit node:22 ./brain add tasks-liberamente
```

Per vedere il vault in Obsidian sul computer, aggiungi `-v "$HOME/sbk-vault:/root/SecondBrain"` al primo comando: il vault viene scritto nella cartella `sbk-vault` della tua home. Quando hai finito, `docker volume rm sbk-test` cancella tutto.

### 2. I passi che puoi fare solo tu

Alcune cose il kit non può farle al posto tuo: aprire il vault in Obsidian, accedere a un connettore, creare un'attività programmata. Alla fine del setup la CLI te le elenca e si offre di accompagnarti, un passo alla volta:

```
[4/11] Connect Plaud to your agent  Plaud recorder
  Claude: Settings > Connectors, add Plaud and sign in with your Plaud account.
  Link: https://claude.ai/settings/connectors
  › Open it now? [Y/n]:
  › Enter when done, s to skip, q to stop:
```

- **Link:** apre la pagina giusta nel browser.
- **Text to paste** (per esempio il prompt di un'attività programmata): te lo mostra e lo copia negli appunti.
- **Say:** una frase da provare in una nuova sessione dell'agente, per verificare che il passo funzioni.
- **Invio** segna il passo come fatto, **s** lo salta per ora, **q** si ferma. Il kit ricorda cosa hai fatto (in `local/guide.json`).

Riprendi da dove eri con `./brain next`. `./brain next --all` mostra di nuovo tutti i passi, e `./brain status` li elenca con una ✓ accanto a quelli fatti. Quando aggiungi un modulo con `./brain add`, la CLI ti propone subito i suoi passi.

### 3. Apri il vault

Aprilo in Obsidian ("Apri cartella come vault"). Trovi `Inbox`, `wiki` (persone, progetti, meeting, giorni, concetti, log), `Logs` e `Bases`. Due note d'esempio mostrano il formato: cancellale quando hai quelle vere.

### 4. Collega l'agente

- **Claude Code, Codex, Cursor:** avvia una sessione nella cartella del vault. Per averlo in ogni progetto: `python3 tools/kit.py install --global` (aggiunge un blocco marcato a `~/.claude/CLAUDE.md` e `~/.codex/AGENTS.md`).
- **Claude Desktop o Cowork:** dai accesso alla cartella del vault e incolla una volta `generated/claude-account.txt` nelle preferenze personali.

### 5. Usalo

Parla normalmente. Frasi utili:

- "segnati che abbiamo deciso di spostare il lancio a marzo" salva una decisione.
- "cosa avevamo deciso sul lancio?" la ritrova.
- "Anna Rossi è la nuova responsabile del design" crea la nota della persona.
- "cosa ho da fare?" elenca i task.

Alla fine di un lavoro significativo l'agente ti dice in una riga cosa ha salvato.

---

## Intermedio

Ogni modulo qui sotto ha qualche passo che puoi fare solo tu (un account, un connettore, un'attività programmata). `./brain add` si offre di accompagnarti, e `./brain next` li riprende quando vuoi.

### Task in LiberaMente

`./brain add tasks-liberamente`, poi aggiungi il connettore LiberaMente al tuo agente. È un connettore personalizzato: in Claude, Impostazioni > Connettori > Aggiungi connettore personalizzato con l'indirizzo `https://www.liberamente.app/api/mcp` (l'app LiberaMente lo mostra in Impostazioni > Agenti AI, con i passi per ChatGPT e Cursor). In Claude Code: `claude mcp add --transport http liberamente https://www.liberamente.app/api/mcp`, poi `/mcp` per accedere dal browser; la chiave API non serve. Scegli Accesso completo, così l'agente può anche completare i task. Da lì gli impegni presi in meeting e memo finiscono nell'Inbox di LiberaMente, e "cosa ho da fare?" legge LiberaMente in tempo reale.

### Meeting e memo vocali

Scegli i registratori che usi. Ognuno richiede il modulo comune `meetings`, che `./brain add` attiva da solo.

- `./brain add recorder-google-meet`: installa l'Apps Script della cartella del modulo nel tuo account Google e indica la cartella sincronizzata da Google Drive per desktop.
- `./brain add recorder-wispr-flow`: attiva il registratore di Wispr Flow e aggiungi il suo connettore.
- `./brain add recorder-plaud`: abbina il dispositivo Plaud e aggiungi il suo connettore.

Poi di' "elabora i meeting". Un meeting registrato due volte (per esempio Wispr Flow e Google Meet) diventa una sola nota con entrambe le fonti. I transcript non vengono mai copiati: solo riassunti, decisioni e action item.

### Routine quotidiane

`./brain add routines` chiede gli orari del mattino e della sera. Provale a mano ("briefing del mattino"), poi crea due attività pianificate in Claude Desktop o Cowork con il testo di `generated/routine-morning.txt` e `generated/routine-evening.txt`. Per agenda e mail aggiungi i connettori Google Calendar e Gmail all'agente, oppure `./brain add google-context` per una fotografia due volte al giorno che non copia mai il testo delle mail.

---

## Avanzato

### Accesso da telefono e web

`./brain add remote-access`, poi segui `modules/remote-access/README.md`: il vault va in un repository GitHub privato sincronizzato dal plugin Obsidian Git, e un piccolo Worker nel tuo account Cloudflare lo espone come connettore per l'app Claude. Dal telefono puoi cercare, leggere, catturare e aggiungere; niente si può sovrascrivere o cancellare, e le cartelle private restano irraggiungibili.

### Più agenti, stesse regole

Ogni agente legge lo stesso `_kit/INSTRUCTIONS.md`. Cambia i moduli con `./brain`, mai modificando quel file: `./brain status` ti dice se il vault ha la versione corrente.

### Un modulo tuo

Copia la cartella più simile in `modules/`, modifica `module.json`, `instructions.md` e il prompt, poi `./brain add <tuo-modulo>`. Vedi `modules/README.md`.

---

## Problemi frequenti

| Problema | Soluzione |
| --- | --- |
| L'agente non sembra conoscere le regole | Apri una sessione nuova; controlla `./brain status`; per Claude Desktop incolla `generated/claude-account.txt` |
| `Error: module 'x' requires 'meetings'` | Usa `./brain add x`, che aggiunge da solo i requisiti |
| Un registratore dice che mancano gli strumenti | Aggiungi il connettore di quel servizio all'agente e apri una sessione nuova |
| Le routine non sono partite | Le attività pianificate girano solo con l'app aperta e il computer acceso |
| Dal telefono la ricerca dice "the vault is being indexed" | Ripeti la richiesta: il primo indice si riempie in poche chiamate |
