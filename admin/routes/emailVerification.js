import express from "express"
import userModel from "../../models/User.js"
import { welcomeEmail } from "../utils/Email.js"
import generateTokenAndSetCookies from "../utils/generateTokenAndSetCookies.js"
const router = express.Router()


router.post("/", async (req, res) => {
    const { code, email } = req.body
    if (!email || !code) {
        return res.status(400).json({ msg: "Email and code are required" })
    }
    const user = await userModel.findOne({ email }).select('+verificationCode')
    if (!user) {
        return res.status(404).json({ msg: "User not found" })
    }
    if (user.verificationCode && String(user.verificationCode).trim() === String(code).trim()) {
        user.isVerified = true
        user.verificationCode = undefined
        const token = generateTokenAndSetCookies(res,user._id,email,user.name)
        res.status(201).json({
            id: user._id,
            name: user.name,
            email: user.email,
            msg: "successfully regestor",
            token,
        })
        welcomeEmail(user.name, user.email)

    } else {
        res.status(401).json({ msg: "incorrect credentials " })
    }
    await user.save()
})
export default router
