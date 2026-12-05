# Live translation on NeoLinguaMeet: a guide for developers

## The short answer

**There is no "translate" endpoint in the public API today.** The developer API at `https://neolinguameet.com/api/v1` (API key `nc_live_…`) covers:
- meetings;
- guest join tokens;
- events;
- recordings.

It does not cover translation. The reference is at https://neolinguameet.com/docs.

Translation is part of the meeting itself. Everyone in a meeting picks the language they want under **Hear this meeting in**. We turn each speaker's words into captions, translate them and speak them in that language, all on our side.

So the way to give your users translation is to **put a NeoLinguaMeet meeting on your site**. Translation comes with it. You do not call a translation API yourself.

There are two ways in, plus one thing that does not exist yet.

### How a meeting's translation works

Nothing here needs code from you. It explains what your users will see and hear.

- **Captions.** Each speaker's words become captions, sentence by sentence. Each caption carries the language it was spoken in, and that language goes with the caption to be translated.
- **Translation.** Neo Translate, our own engine, or DeepL translates each sentence, depending on the meeting owner's account. When Neo Translate can't answer a sentence, DeepL translates that sentence instead, so the meeting keeps its translation. Each sentence is translated once per language per meeting, and every listener of that language gets the same text.
- **Speech.** The translation is read aloud in the speaker's own voice when they have one: a cloned voice, made only with their recorded consent. Otherwise it is read in a natural voice, where the meeting owner has that. When neither is available, the listener's own device reads it.
- **Phones.** The NeoLinguaMeet app does the same from version 1.2.25.

---

## 1. Embed a meeting with translation built in (recommended)

This is the **Partner zones widget**. Each zone or group on your site gets its own meeting, and your visitors join it under their own names, without a NeoLinguaMeet sign-in. They get:
- the meeting itself;
- live captions;
- live translation into their language.

This is how herald.prayerclouds.org works today.

### What we set up for you

We create a partner integration in our admin. You get:
- a **secret key** (`nlm_pk_…`), shown once and sent to you over a safe channel. It goes in your server's environment and never in the browser;
- approval for the website address(es) the widget will run on.

Translation follows the plan of the account that owns the meetings, and it needs **Pro or above**.

### What your developer builds

**Step 1. Your server asks for a one-time join code** for each visitor, right before showing the meeting:

```http
POST https://neolinguameet.com/api/partner/v1/join-sessions
Authorization: Bearer nlm_pk_…
Content-Type: application/json

{
  "zoneId": "FALF",
  "origin": "https://your-site.example",
  "user": { "id": "u_123", "displayName": "Grace Okafor" }
}
```

The reply is `{ "code": "nlm_jc_…", "expiresAt": "…", "meeting": { … } }`. The code lasts 2 minutes, works once, and only from that `origin`.

**Step 2. Your page shows the meeting** with our widget:

```html
<div id="meeting"></div>
<script src="https://neolinguameet.com/widget/v1.js"></script>
<script>
  const widget = NeoLinguaMeetWidget.mount({
    container: "#meeting",
    sessionEndpoint: "/api/meeting/session?zone=FALF", // YOUR endpoint from step 1, returns { code }
    height: 640,
    theme: "dark",
  });
  widget.on("joined", () => console.log("in the meeting"));
</script>
```

Inside the frame, each visitor picks their language and hears and reads the meeting in it. You do nothing else for translation.

The full guide covers every field, error code, widget event, guests, waiting room and security. It is in `docs/integrations/partner-zones.md`, and we can send it, along with a working sample server (`examples/prayerclouds/`).

> **Note:** the simpler API embed, an iframe of `/embed/meeting?token=…` with a token from `POST /api/v1/meetings/{id}/tokens`, is **video and audio only**. It has **no** captions or translation. For translation, use the Partner zones widget above.

---

## 2. Translated captions of a live broadcast, as a stream

This is only for our **broadcast** player: a live programme watched by an audience, not a two-way meeting. A server listens to the programme, transcribes it, translates it and streams the lines:

```
GET <translation server>/translations/<room>/<lang>
Accept: text/event-stream
```

- `<room>` is the broadcast's room name, and `<lang>` is a short language code (`fr`, `es`, `de`, `pt-br`, `sw`, …).
- It is a standard Server-Sent Events stream, readable from a browser with `new EventSource(url)`. Each event is one JSON line:

  ```json
  { "lang": "fr", "text": "Bonjour à tous", "original": "Hello everyone", "seq": 42, "ts": 1733300000000, "final": true }
  ```

- A new listener gets the last line straight away, then each new line as it is spoken.
- It works only while that broadcast is live.

Ask us for the server address if you need this one.

---

## 3. Not available yet: "translate this text" or "translate this audio" for your own app

There is no endpoint where your server sends text or audio and gets a translation back.

Our internal translate route exists only for people **inside** one of our meetings. It is tied to their meeting session and limited to Pro meetings. Each call is capped at 2,000 characters, and widget visitors are limited to 120 calls a minute. It is not open to API keys.

If your product needs translation outside a NeoLinguaMeet meeting, for example in your own player or chat, tell us what you need. It would be new work on our side.
