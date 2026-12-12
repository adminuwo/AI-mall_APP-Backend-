import { v4 as uuidv4 } from 'uuid';
import Guest from '../models/Guest.js';

export const identifyGuest = async (req, res, next) => {
    // If authenticated as user, guest logic is not needed for limits (but session might need it)
    if (req.user) return next();

    let guestId = req.cookies.guest_id;
    const fingerprint = req.headers['x-device-fingerprint'];
    const ip = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress;

    try {
        let guest;

        // 1. Only trust server-issued HttpOnly guest_id cookie for session lookup
        // Do NOT look up existing guest sessions by spoofable x-device-fingerprint headers or shared IPs
        if (guestId && guestId !== 'undefined' && guestId !== 'null') {
            guest = await Guest.findOne({ guestId });
        }

        // 2. Create new guest if no valid guest_id cookie matched
        if (!guest) {
            guestId = `guest_${uuidv4()}`;
            guest = new Guest({
                guestId,
                fingerprint,
                ip,
                sessionIds: []
            });
            await guest.save();
        } else {
            // Update metadata on existing cookie-bound guest
            let updated = false;
            if (fingerprint && guest.fingerprint !== fingerprint) {
                guest.fingerprint = fingerprint;
                updated = true;
            }
            if (ip && guest.ip !== ip) {
                guest.ip = ip;
                updated = true;
            }
            if (updated) await guest.save();
        }

        // Set HttpOnly cookie
        res.cookie('guest_id', guestId, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
            maxAge: 365 * 24 * 60 * 60 * 1000 // 1 year
        });

        req.guest = guest;
        next();
    } catch (error) {
        console.error('[GUEST MIDDLEWARE ERROR]', error);
        next();
    }
};
