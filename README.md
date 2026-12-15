# Flowr

Make a plug-in Wallflower smart. Flowr puts a Bath & Body Works Wallflower (or any plug-in fragrance
warmer) on a schedule, sets how strong it smells, tracks how much bulb is left, and shows up in Apple Home.

It works with a **Shelly Plug US Gen4**. A small script runs on the plug itself, so your schedule and
strength keep working through a reboot or a Wi-Fi outage.

See it running: **https://flowr.kithold.com**

## What's in here

| Folder | What it is |
|---|---|
| `plug/flowr-plug.js` | The script that runs on the Shelly. It switches the heater in cycles (Low 10 on / 30 off, Medium 15/15, High 30/10, Max always), follows your schedule, counts real heating time, and notices when Apple Home or Siri flips the outlet |
| `public/` | The web app (`/app/`, plain JavaScript, no build step), the API (`/api/`, PHP) and the project page |
| `server/` | PHP: settings, plug check-ins, bulb math, sign-in with Google and Apple, nightly backup |
| `database/`, `migrations/` | MySQL schema |
| `homebridge/` | `homebridge-flowr`: each diffuser shows up in Apple Home as an air purifier (fan speed = strength, Auto = schedule, filter life = bulb left, reset filter = new bulb) |
| `tools/install-plug.sh` | Puts the plug script on a Shelly over your Wi-Fi |
| `tools/mock-plug.mjs` | A pretend Shelly that runs the real plug script, so you can try everything without hardware |

## Why the Shelly Plug US Gen4

Most smart plugs can only switch on and off when their own app or cloud tells them to. Flowr needs more than that, and the Shelly Plug US Gen4 is the one plug we found that does all of it:

- **It runs Flowr itself.** Shelly plugs can run small scripts. Flowr's script lives on the plug and runs your schedule and strength there, so your Wallflower keeps going if your Wi-Fi or the Flowr server goes down.
- **It measures power.** The plug reports how many watts are flowing. That's how Flowr counts the minutes the heater actually ran (so "bulb left" is real, not a guess from the calendar), and how it can tell a plug with no Wallflower in it from one that's heating.
- **No cloud account.** The plug has a local API, so the installer talks to it straight over your Wi-Fi, and the plug talks straight to your Flowr server. No Shelly account in the middle.
- **Apple Home built in.** It speaks Matter, so you can add it to Apple Home by scanning the code on the plug, which also gets it on your Wi-Fi.
- **Rated for the job.** It's UL listed and rated for 15 amps. A Wallflower draws a few watts.

Other plugs may work later, but they'd need to run code and measure power to keep these features.

## Run it yourself

You need PHP 8.2+, MySQL or MariaDB, and Node 20+ for the tools.

```bash
cp .env.example .env                 # then fill in your database settings
./migrate.sh                         # creates the tables
env OWNER_EMAIL=you@example.com OWNER_NAME=You OWNER_PASSWORD=choose-a-password php scripts/seed-user.php
php -S localhost:8091 -t public server/dev-router.php
```

Open http://localhost:8091/app/ and sign in. Add a diffuser, and the app shows the command that connects a plug.

No plug yet? Run the pretend one against your diffuser's plug address:

```bash
node tools/mock-plug.mjs http://localhost:8091/api/plug/<token> --speed 60
curl localhost:8092/home/off          # pretend Apple Home turned it off
```

For a real plug, get it on your Wi-Fi (scan its code in the Home app, or use the Shelly app), then from a computer on the same network:

```bash
./tools/install-plug.sh <plug-ip> <token> https://your-flowr-server
```

On a real server, point the web root at `public/`. `server/`, `database/` and `.env` must sit above it.

### Sign in with Google and Apple

Optional. Put your own Google web client ID and Apple Services ID in `server/oauth.php`. Leave them as
`YOUR_...` placeholders and those buttons stay hidden.

### Apple Home

Install `homebridge/` as a Homebridge plugin and give it your server address and the bridge token from
the app's Setup tab. The plug also works in Apple Home on its own (Matter) as a simple on/off outlet.

## How the plug and server talk

- The plug reads `GET /api/plug/<token>` every 30 seconds: on or off, strength, schedule, time zone.
- It reports to `POST /api/plug/<token>/report` every minute: power draw and how many seconds it heated.
- Settings are cached on the plug, so it keeps going if the server is down.

## Safety and warranty

Flowr only turns a plug on and off, but it's your plug, your warmer and your outlet. Follow the makers'
warnings. Installing scripts on a plug may void its warranty. This software is provided as is, with no
warranty of any kind (see LICENSE).

## License

Code: [Apache License 2.0](LICENSE). The Flowr name, logo and site artwork aren't covered (see [NOTICE](NOTICE)).
Not affiliated with Bath & Body Works, Shelly, Apple or Google. Wallflowers is a trademark of Bath & Body Works.
