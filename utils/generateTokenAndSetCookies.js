import jwt from "jsonwebtoken";

export default function generateTokenAndSetCookies(res, id, email, name, role) {
  try {
    const secret = process.env.JWT_SECRET;
    if (!secret || secret === 'fallback_secret') {
      throw new Error('JWT_SECRET environment variable must be configured securely');
    }
    const tokenEx = (process.env.TOKEN_EX || '7d').trim()
    console.log(`[JWT DEBUG] Signing token for ${email} with expiry ${tokenEx}`);
    const token = jwt.sign({ id, email, name, role }, secret, { expiresIn: tokenEx })
    // Calculate maxAge in MS (Fallback to 7d)
    let maxAgeMS = 7 * 24 * 60 * 60 * 1000;
    if (tokenEx.endsWith('d')) {
      maxAgeMS = parseInt(tokenEx) * 24 * 60 * 60 * 1000;
    } else if (tokenEx.endsWith('h')) {
      maxAgeMS = parseInt(tokenEx) * 60 * 60 * 1000;
    }

    res.cookie("token", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: maxAgeMS, 
    });
    return token
  } catch (err) {
    console.error(`[JWT ERROR] Failed to sign token: ${err.message}`);
    throw err; // Re-throw to be caught by route handler
  }
}






