# Stripes Soundboard website

Anyone can upload an MP3. It waits in the admin panel until it's approved, then it goes live on the
site and in the list mod menus read:

```
https://sounds.stripes.lol/SoundIndex.txt
```

Each line is `Name;URL`. The site makes this list itself, so it updates within seconds of a change.
The `SoundIndex.txt` in the main folder of this repo only has the first 33 songs.

It's a Cloudflare Worker, with a D1 database for titles and an R2 bucket for the MP3s.

## Put it online

From this folder, signed in to Cloudflare:

```bash
npm install
```

```bash
npm run deploy
```

```bash
npx wrangler secret put ADMIN_PASSWORD
```

The first deploy creates the database, the bucket and the `sounds.stripes.lol` address. To use another
address, change `routes` in `wrangler.jsonc` first.

The password needs at least 8 characters, though longer is much safer, and admin stays off until it's set. Use one you don't use
anywhere else. Changing it signs out every device.

In Cloudflare, also turn on **SSL/TLS > Edge Certificates > Always Use HTTPS** for the domain.

## Run it on your computer

Make a file called `.dev.vars` with `ADMIN_PASSWORD="something for testing"` in it, then:

```bash
npm run dev
```

`npm test` runs the real site locally against an empty database and tries to break into it.

## How admin is protected

- The password is a Cloudflare secret. It isn't in the code, the database or the page.
- Five wrong tries blocks that visitor for 15 minutes.
- Every admin action is checked on the server. The admin page has no data in it until you sign in.
- Signing in lasts 24 hours. The cookie can't be read by scripts or used by other websites.
- Uploads must really be MP3s, up to 15 MB. Each visitor can send 12 an hour and 40 a day.
- A sound that's already on the board can't be sent in again. Editing its tags, changing its volume or
  saving it in another quality doesn't get around that. Cutting it shorter does, so listen before you approve.
- Titles are cleaned so they can't add fake lines to the list or point a menu outside its folder.

The font is Archivo, under the SIL Open Font License (`public/fonts/OFL.txt`).
