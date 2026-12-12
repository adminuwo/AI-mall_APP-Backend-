export const isAdminUser = (user) => {
    if (!user) return false;
    if (user.role?.toLowerCase?.() === 'admin') return true;

    const adminEmails = [
        process.env.ADMIN_EMAIL,
        ...(process.env.ADMIN_EMAILS || '').split(','),
        'admin@uwo24.com',
    ]
        .map((email) => email?.trim?.().toLowerCase?.())
        .filter(Boolean);

    const userEmail = user.email?.trim?.().toLowerCase?.();
    return Boolean(userEmail && adminEmails.includes(userEmail));
};

export const isAdmin = (req, res, next) => {
    if (isAdminUser(req.user)) {
        next();
    } else {
        console.warn(`[SECURITY] Unauthorized access attempt to ${req.originalUrl} by user ${req.user?.id || 'Unknown'}`);
        res.status(403).json({ error: "Access Denied. Administrator privileges required." });
    }
};
