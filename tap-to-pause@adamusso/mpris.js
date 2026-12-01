// SPDX-License-Identifier: GPL-2.0-or-later
//
// Pausing and resuming media players over MPRIS (D-Bus).
//
// Players are remembered by their unique connection name (:1.123), not by
// their org.mpris.* name. When an app restarts it gets a new connection, so
// we never start playback in an app we did not pause.
//
// This module does not use anything from GNOME Shell.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const MPRIS_PREFIX = 'org.mpris.MediaPlayer2.';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const PLAYER_IFACE = 'org.mpris.MediaPlayer2.Player';

const DBUS_NAME = 'org.freedesktop.DBus';
const DBUS_PATH = '/org/freedesktop/DBus';

// playerctld only forwards commands to the other players (which we control
// directly) and is D-Bus activatable, so we skip it.
const SKIP_NAMES = new Set([`${MPRIS_PREFIX}playerctld`]);

const TIMEOUT_MS = 1000;

function call(bus, dest, path, iface, method, params, replyType, cancellable) {
    return bus.call(dest, path, iface, method, params,
        replyType ? new GLib.VariantType(replyType) : null,
        Gio.DBusCallFlags.NO_AUTO_START, TIMEOUT_MS, cancellable);
}

function isCancelled(e) {
    return e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);
}

// Runs a D-Bus request and returns null when the player is gone or does
// not answer. Cancellation is passed through.
async function tryCall(promise) {
    try {
        return await promise;
    } catch (e) {
        if (isCancelled(e))
            throw e;
        return null;
    }
}

// Unique connection names of all players (one MPRIS object per connection)
async function listPlayers(bus, cancellable) {
    const reply = await call(bus, DBUS_NAME, DBUS_PATH, DBUS_NAME,
        'ListNames', null, '(as)', cancellable);
    const [names] = reply.deepUnpack();

    const owners = await Promise.all(names
        .filter(n => n.startsWith(MPRIS_PREFIX) && !SKIP_NAMES.has(n))
        .map(async n => {
            const r = await tryCall(call(bus, DBUS_NAME, DBUS_PATH, DBUS_NAME,
                'GetNameOwner', new GLib.Variant('(s)', [n]), '(s)', cancellable));
            return r?.deepUnpack()[0];
        }));
    return [...new Set(owners.filter(Boolean))];
}

async function getStatus(bus, player, cancellable) {
    const reply = await tryCall(call(bus, player, MPRIS_PATH,
        'org.freedesktop.DBus.Properties', 'Get',
        new GLib.Variant('(ss)', [PLAYER_IFACE, 'PlaybackStatus']),
        '(v)', cancellable));
    return reply?.recursiveUnpack()[0] ?? null;
}

async function control(bus, player, method, cancellable) {
    const reply = await tryCall(call(bus, player, MPRIS_PATH, PLAYER_IFACE,
        method, null, null, cancellable));
    return reply !== null;
}

/**
 * Pauses every player that is playing.
 * Returns the players it paused (for resumePlayers).
 */
export async function pauseAllPlayers(cancellable = null, bus = Gio.DBus.session) {
    const players = await listPlayers(bus, cancellable);
    const paused = await Promise.all(players.map(async player => {
        if (await getStatus(bus, player, cancellable) !== 'Playing')
            return null;
        // Live streams without CanPause can at least be stopped
        if (await control(bus, player, 'Pause', cancellable) ||
            await control(bus, player, 'Stop', cancellable))
            return player;
        return null;
    }));
    return paused.filter(Boolean);
}

/**
 * Resumes players paused by pauseAllPlayers, if they still exist and
 * nobody started them in the meantime. Returns how many were resumed.
 */
export async function resumePlayers(players, cancellable = null, bus = Gio.DBus.session) {
    const resumed = await Promise.all(players.map(async player => {
        const status = await getStatus(bus, player, cancellable);
        if (status !== 'Paused' && status !== 'Stopped')
            return false;
        return control(bus, player, 'Play', cancellable);
    }));
    return resumed.filter(Boolean).length;
}
