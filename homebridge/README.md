# homebridge-flowr

Puts each of your Flowr diffusers in Apple Home as an air purifier, so the everyday controls work from the Home app and Siri.

| In Flowr | In Apple Home |
|---|---|
| Power | On / Off, and Siri |
| Low, Medium, High, Max | Fan speed 25, 50, 75, 100% |
| Follow my schedule | Auto shows the schedule is on. Picking Auto while it runs turns the schedule on; Manual and turning it on never change it (turn the schedule off in the Flowr app) |
| Bulb left | Filter life % |
| Running low | Home's own "replace filter" alert |
| Refilled | Reset Filter |
| Scent name | Rename the air purifier in Home (tile, Settings, then the air purifier) |
| Away | An Away switch, ready for scenes |

Turning it off from Home or Siri pauses Flowr. Turning it back on picks up where it left off.

## What You Need

- A Flowr account with at least one diffuser (the plug set up and checking in)
- [Homebridge](https://homebridge.io) with the Homebridge UI, already paired with Apple Home
- Your **Bridge Token**: in the Flowr app, open **Setup** and tap the copy button next to it. Keep it private.

## Install

The plugin isn't on npm yet, so install it from the GitHub release.

1. In the Homebridge UI, open **Terminal** and run:

   ```bash
   npm install --save https://github.com/lifeisbeta/flowr-home/releases/download/homebridge-flowr-v0.1.4/homebridge-flowr-0.1.4.tgz
   ```

2. Open **Plugins**, find **Flowr** and open its settings. Paste your Bridge Token and click **Save**.
   Leave Flowr Server as `https://flowr.kithold.com` unless you run your own server.
3. Restart Homebridge. Each diffuser shows up in the Home app as an air purifier, in the room it was last in.

## Settings

| Setting | Default | What It Does |
|---|---|---|
| Flowr Server | `https://flowr.kithold.com` | Your Flowr server |
| Bridge Token | | From the Flowr app's Setup tab |
| Check Flowr Every (Seconds) | 20 | How often Home picks up changes made in the Flowr app |
| Replace-Bulb Warning At (%) | 15 | When Home shows its "replace filter" alert |

## Good to Know

- The plugin talks to the Flowr server, not to the plug, so Homebridge doesn't need to be on the same network as your plugs.
- If you also added the Shelly to Apple Home on its own, Home shows two tiles: the plug's on/off switch and the Flowr air purifier. Use the air purifier, and hide the switch (tile, Settings, turn off **Show in Home View**). Removing the Shelly from Home can reset its Wi-Fi setup, so hiding it is the safe choice.
