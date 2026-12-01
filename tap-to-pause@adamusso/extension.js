// SPDX-License-Identifier: GPL-2.0-or-later
//
// A four-finger tap on the touchpad pauses every MPRIS player that is
// playing. The next tap, when nothing plays, resumes exactly those players.
//
// The tap is built from libinput's hold gesture: HOLD BEGIN when the fingers
// rest on the touchpad, HOLD END when they lift. If the fingers move,
// libinput cancels the hold, so four-finger swipes and pinches keep working.
// Events are only observed, never stopped.
//
// libinput starts a hold after ~180 ms of resting fingers, so a very fast
// tap is not recognised.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {pauseAllPlayers, resumePlayers} from './mpris.js';

const FINGERS = 4;
const MAX_HOLD_MS = 300; // longest hold that still counts as a tap

const PAUSE_ICON = 'media-playback-pause-symbolic';
const PLAY_ICON = 'media-playback-start-symbolic';

// D-Bus names of the players we paused. Kept outside the instance so a
// screen lock (which disables the extension) does not forget them.
let pausedPlayers = [];

export default class TapToPauseExtension extends Extension {
    enable() {
        this._armed = false;
        this._holdBegin = 0;
        this._busy = false;
        this._cancellable = new Gio.Cancellable();
        global.stage.connectObject('captured-event::touchpad',
            this._onEvent.bind(this), this);
    }

    disable() {
        global.stage.disconnectObject(this);
        this._cancellable.cancel();
        this._cancellable = null;
    }

    _onEvent(_actor, event) {
        const type = event.type();

        // The fingers moved: a swipe or pinch, not a tap
        if (type === Clutter.EventType.TOUCHPAD_SWIPE ||
            type === Clutter.EventType.TOUCHPAD_PINCH) {
            this._armed = false;
            return Clutter.EVENT_PROPAGATE;
        }

        if (type !== Clutter.EventType.TOUCHPAD_HOLD)
            return Clutter.EVENT_PROPAGATE;

        const fingers = event.get_touchpad_gesture_finger_count();

        switch (event.get_gesture_phase()) {
        case Clutter.TouchpadGesturePhase.BEGIN:
            this._armed = fingers === FINGERS;
            this._holdBegin = event.get_time();
            break;
        case Clutter.TouchpadGesturePhase.END:
            if (this._armed && fingers === FINGERS &&
                event.get_time() - this._holdBegin <= MAX_HOLD_MS)
                this._onTap();
            this._armed = false;
            break;
        default: // CANCEL: the hold turned into a swipe or pinch
            this._armed = false;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    async _onTap() {
        // A second tap while players are still answering would undo the pause
        if (this._busy)
            return;
        this._busy = true;

        const cancellable = this._cancellable;
        try {
            await this._toggle(cancellable);
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.warn(`tap-to-pause: ${e.message}`);
        } finally {
            this._busy = false;
        }
    }

    async _toggle(cancellable) {
        const paused = await pauseAllPlayers(cancellable);
        if (paused.length > 0) {
            pausedPlayers = paused;
            this._showOsd(cancellable, PAUSE_ICON, 'Paused');
            return;
        }

        if (pausedPlayers.length === 0)
            return;
        const players = pausedPlayers;
        pausedPlayers = [];
        if (await resumePlayers(players, cancellable) > 0)
            this._showOsd(cancellable, PLAY_ICON, 'Resumed');
    }

    _showOsd(cancellable, icon, label) {
        // The extension may have been disabled in the meantime
        if (!cancellable.is_cancelled())
            Main.osdWindowManager.showAll(Gio.ThemedIcon.new(icon), label, null);
    }
}
