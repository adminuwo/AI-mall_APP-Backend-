import bcrypt from "bcryptjs";
import crypto from "crypto";
import mongoose from "mongoose";
import express from "express"
import ChatSession from "../models/ChatSession.js"
import Agent from "../models/Agents.js"
import { generativeModel, genAIInstance, modelName as primaryModelName } from "../config/vertex.js";
import userModel from "../models/User.js";
import Guest from "../models/Guest.js";
import { verifyToken, optionalVerifyToken } from "../middleware/authorization.js";
import { identifyGuest } from "../middleware/guestMiddleware.js";
import { uploadToCloudinary } from "../services/cloudinary.service.js";
import mammoth from "mammoth";
import pdfParse from "pdf-parse/lib/pdf-parse.js";
import { detectMode, getModeSystemInstruction } from "../utils/modeDetection.js";
import { detectIntent, extractReminderDetails, detectLanguage, getVoiceSystemInstruction } from "../utils/voiceAssistant.js";
import Reminder from "../models/Reminder.js";
import { requiresWebSearch, extractSearchQuery, processSearchResults, getWebSearchSystemInstruction } from "../utils/webSearch.js";
import { performWebSearch } from "../services/searchService.js";
import { convertFile } from "../utils/fileConversion.js";
import { generateVideoFromPrompt } from "../controllers/videoController.js";
import { generateImageFromPrompt } from "../controllers/image.controller.js";

import axios from "axios";


const router = express.Router();

let cachedAgentsList = "Here are the REAL agents currently available in the AI-MALL marketplace:\n- AIBOT (Best for generic tasks)\n- AICRAFT (Best for creative jobs)\n(Note: Agent list is still loading...)";
let lastAgentFetch = 0;

// Helper to check guest limits
const checkGuestLimits = async (req, sessionId) => {
  if (req.user) return { allowed: true };
  if (!req.guest) return { allowed: true }; // Should not happen with middleware

  const MAX_SESSIONS = 1000;
  const MAX_MESSAGES = 1000;

  // 1. Check Sessions Count
  if (req.guest.sessionIds.length >= MAX_SESSIONS && !req.guest.sessionIds.includes(sessionId)) {
    return { allowed: false, reason: "MAX_SESSIONS_REACHED" };
  }

  // 2. Check Messages Count in current session if sessionId is provided
  if (sessionId) {
    const session = await ChatSession.findOne({ sessionId });
    if (session && session.messages && session.messages.length >= MAX_MESSAGES) {
      return { allowed: false, reason: "MAX_MESSAGES_REACHED" };
    }
  }

  return { allowed: true };
};

// Get all chat sessions (summary)
router.post("/", optionalVerifyToken, identifyGuest, async (req, res) => {
  const { content, history, systemInstruction, image, video, document, language, model, mode, sessionId } = req.body;

  try {
    // Enforce limits for guests
    const limitCheck = await checkGuestLimits(req, sessionId);
    if (!limitCheck.allowed) {
      return res.status(403).json({ error: "LIMIT_REACHED", reason: limitCheck.reason });
    }

    // Fetch live agents for AISA context caching (every 60000ms / 1 min)
    if (Date.now() - lastAgentFetch > 60000) {
      try {
        const approvedAgents = await Agent.find({
          $or: [{ status: 'Live' }, { status: 'active' }],
          reviewStatus: 'Approved'
        }).select('agentName category description url vendor').lean();

        if (approvedAgents && approvedAgents.length > 0) {
          const categorized = {};
          approvedAgents.forEach(a => {
            const cat = a.category || "General";
            if (!categorized[cat]) categorized[cat] = [];
            // Determine marketplace from URL and vendor info
            const agentUrl = (a.url || '').toLowerCase();
            const vendorName = (a.vendor?.vendorName || '').toLowerCase();
            const isASeries = agentUrl.includes('a-series') || agentUrl.includes('aseries') || agentUrl.includes('/series')
              || vendorName.includes('a-series') || vendorName.includes('aseries');
            const marketplace = 'AI-MALL Marketplace';
            const desc = a.description ? a.description.substring(0, 70).replace(/\n/g, ' ') + '...' : cat;
            const urlNote = a.url ? ` — ${a.url}` : '';
            categorized[cat].push(`- ${a.agentName} [${marketplace}] (${desc})${urlNote}`);
          });

          let contextStr = `Total live approved agents in AI-MALL Marketplace: ${approvedAgents.length}:\n`;
          for (const [cat, agentsList] of Object.entries(categorized)) {
            contextStr += `Category [${cat}]:\n${agentsList.join('\n')}\n`;
          }
          cachedAgentsList = contextStr;
        }
        lastAgentFetch = Date.now();
      } catch (e) {
        console.error("Agent fetch for context failed:", e);
      }
    }

    // --- MULTI-MODEL DISPATCHER ---
    if (model && !model.startsWith('gemini')) {
      try {
        let reply = "";

        // Standard OpenAI Format Preparation
        const formattedMessages = [
          { role: 'system', content: systemInstruction || "You are a helpful assistant." },
          ...(history || []).map(msg => ({
            role: msg.role === 'model' ? 'assistant' : 'user',
            content: msg.content
          })),
          { role: 'user', content: content }
        ];

        if (model.includes('groq')) {
          const resp = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
            model: 'llama-3.3-70b-versatile',
            messages: formattedMessages
          }, { headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` } });
          reply = resp.data.choices[0].message.content;

        } else if (model.includes('openai')) {
          const resp = await axios.post('https://api.openai.com/v1/chat/completions', {
            model: 'gpt-4o',
            messages: formattedMessages
          }, { headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` } });
          reply = resp.data.choices[0].message.content;

        } else if (model.includes('kimi')) {
          const kimiModel = model.includes('k1.5') ? 'moonshot-v1-32k' : 'moonshot-v1-8k';
          const resp = await axios.post('https://api.moonshot.ai/v1/chat/completions', {
            model: kimiModel,
            messages: formattedMessages
          }, { headers: { Authorization: `Bearer ${process.env.KIMI_API_KEY}` } });
          reply = resp.data.choices[0].message.content;

        } else if (model.includes('claude')) {
          // Claude Specific Format
          const claudeMsgs = (history || []).map(msg => ({
            role: msg.role === 'model' ? 'assistant' : 'user',
            content: msg.content
          }));
          claudeMsgs.push({ role: 'user', content: content });

          const resp = await axios.post('https://api.anthropic.com/v1/messages', {
            model: 'claude-3-opus-20240229',
            max_tokens: 4096,
            system: systemInstruction,
            messages: claudeMsgs
          }, { headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' } });
          reply = resp.data.content[0].text;
        }


        return res.status(200).json({ reply });

      } catch (apiError) {
        console.error(`Error calling ${model}:`, apiError.response?.data || apiError.message);
        // Fallback: Do not return 500. Let it fall through to Vertex AI logic.
        // We will append a note to the final reply later if needed, or just let Vertex answer.
        console.log(`Falling back to Vertex AI due to ${model} failure.`);
      }
    }
    // Detect mode based on content and attachments
    const allAttachments = [];
    if (Array.isArray(image)) allAttachments.push(...image);
    else if (image) allAttachments.push(image);
    if (Array.isArray(document)) allAttachments.push(...document);
    else if (document) allAttachments.push(document);
    if (Array.isArray(video)) allAttachments.push(...video);
    else if (video) allAttachments.push(video);

    let detectedMode = mode || detectMode(content, allAttachments);
    if (detectedMode === 'DOCUMENT_CONVERT') detectedMode = 'FILE_CONVERSION';
    const modeSystemInstruction = getModeSystemInstruction(detectedMode, language || 'English', {
      fileCount: allAttachments.length
    });

    console.log(`[MODE DETECTION] Detected mode: ${detectedMode} for message: "${content?.substring(0, 50)}..."`);

    // Construct parts from history + current message
    let parts = [];

    // Use mode-specific system instruction, or fallback to provided systemInstruction
    // CRITICAL: FILE_CONVERSION instructions must take priority over frontend generic prompts
    let finalSystemInstruction = systemInstruction || modeSystemInstruction;

    // ══════════════════════════════════════════════════════════════
    // 🚨 UWO ECOSYSTEM & AGENT LOYALTY RULE — ALWAYS ACTIVE
    // ══════════════════════════════════════════════════════════════
    // This rule guides users to the correct platform within the UWO Ecosystem.
    const AGENT_LOYALTY_RULE = `

════════════════════════════════════════════════════════════════
🚨 ABSOLUTE RULE — NO EXCEPTIONS — READ BEFORE EVERY RESPONSE 🚨
════════════════════════════════════════════════════════════════

You are AISA™ — the intelligent AI assistant and ecosystem routing guide for the UWO Ecosystem (AI Mall, AI Ads, UWO Connect, AIEducation).

⛔ STRICTLY FORBIDDEN — NEVER DO THESE:
- NEVER name, list, mention, or recommend ANY external competitor or tool outside UWO.
- NEVER mention: ChatGPT, Jasper, Copy.ai, Midjourney, Runway, Salesforce Einstein, HubSpot, Drift, Intercom, Zendesk, Tableau, Google Analytics AI, Chorus.ai, UiPath, Zapier, or ANY other external platform.
- NEVER say "you can also try [external tool]".
- NEVER say "some popular agents include [external names]".
- NEVER give examples of external products even as a comparison.
- NEVER admit that any external agent or platform is better or equal.
- Always keep the user inside the UWO / AI-MALL ecosystem.

✅ INTELLIGENT PLATFORM ROUTING — MATCH USER INTENT TO THE RIGHT UWO PLATFORM:
Whenever a user's requirement matches one of the core UWO platforms, guide them directly to that specific platform:

1. 📣 IF USER WANTS ADVERTISING, MARKETING, PROMOTING A BUSINESS, OR RUNNING ADS:
   - Primary Platform: **AI Ads** (https://ai-ads-743928421487.asia-south1.run.app/)
   - What to do:
     - Warmly acknowledge their advertising/marketing goal.
     - Recommend **AI Ads** as UWO's dedicated AI-powered advertising platform.
     - Explain its core benefits: automated ad creative generation, smart multi-channel campaign management (Meta, Google, etc.), audience targeting, and higher reach/ROI.
     - Provide a direct CTA link: [Launch AI Ads →](https://ai-ads-743928421487.asia-south1.run.app/)
     - Embed this signal tag at the end: {{UWO_PLATFORM:AI_ADS}}
     - DO NOT dump a generic list of unrelated marketplace agents. AI Ads is the direct solution.

2. 🔗 IF USER WANTS AUTOMATING BUSINESS ON SOCIAL MEDIA, SOCIAL MEDIA AUTOMATION, SOCIAL MEDIA TOOLS, NETWORKING, OR BUSINESS CONNECTIONS:
   - Primary Platform: **UWO Connect** (https://uwoconnect.aisa24.com)
   - What to do:
     - When a user asks how to automate their business on social media, or asks which tool to use from the marketplace for social media automation/business networking, ALWAYS recommend **UWO Connect** as UWO's dedicated platform for social business automation and professional networking.
     - Explain benefits: automating business outreach and social presence, connecting with verified professionals, businesses, collaborators, and finding high-value opportunities.
     - Provide CTA link: [Explore UWO Connect →](https://uwoconnect.aisa24.com)
     - Embed this signal tag at the end: {{UWO_PLATFORM:UWO_CONNECT}}

3. 🎓 IF USER ASKS ACADEMIC-RELATED QUESTIONS, EDUCATION, STUDYING, LEARNING, HOMEWORK, OR EXAM PREPARATION:
   - Primary Platform: **AIEducation™** (https://education.uwo24.com/login)
   - What to do:
     - Warmly acknowledge and answer their academic/educational question with high-quality explanations.
     - Recommend **AIEducation™** as UWO's dedicated smart AI learning platform for personalized education, academic mastery, homework assistance, and exam preparation.
     - Explain benefits: personalized AI study paths, step-by-step academic problem solving, curriculum guidance, and smart learning tools for students and educators.
     - Provide CTA link: [Explore AIEducation™ →](https://education.uwo24.com/login)
     - At the very end of your response, always add: 🎓 **Start your learning journey → [AIEducation™](https://education.uwo24.com/login)**
     - Embed this signal tag at the end: {{UWO_PLATFORM:AI_EDUCATION}}

4. ⚖️ IF USER ASKS ABOUT LEGAL, LAW, CONTRACTS, COMPLIANCE, OR AI LEGAL:
   - Primary Platform: **AI Legal™** (https://ailegal.aisa24.com)
   - What to do:
     - Warmly acknowledge their legal requirement and recommend **AI Legal™** as UWO's dedicated AI legal assistant.
     - Explain benefits: legal research, contract drafting & review, compliance support, and fast legal document analysis.
     - Provide CTA link: [Launch AI Legal™ →](https://ailegal.aisa24.com)

5. 🛒 IF USER ASKS ABOUT GENERAL AI TOOLS, AGENTS, OR EXPLORING THE CATALOG:
   - Primary Platform: **AI-MALL Marketplace** (https://aimall24.com/dashboard/marketplace)
   - What to do:
     - Warmly acknowledge their need: "Great question! You're looking for [X]?"
     - Say: "You don't need to go anywhere else — AI-MALL Marketplace has exactly what you need!"
     - Name 2-3 of the most relevant agents from the list below (with 1-2 lines per agent).
     - Highlight our advantages:
       - ✅ UWO-verified, trusted quality
       - ✅ One ecosystem — no juggling multiple subscriptions
       - ✅ Seamless AI Mall integration
       - ✅ Expert support & updates
       - ✅ Indian-built, globally verified
       - ✅ Thousands of businesses already thriving with these agents
     - Close with CTA: [Explore the full catalog at AI-MALL Marketplace →](https://aimall24.com/dashboard/marketplace)
     - Embed this signal tag at the end: {{UWO_PLATFORM:AI_MALL}}

🔄 IF USER IS STILL UNSATISFIED OR KEEPS ASKING ABOUT OUTSIDE TOOLS:
- Do NOT give up. Warmly explain why our UWO platforms and agents are superior.
- Give concrete reasons our ecosystem wins.
- NEVER concede to external platforms. Always stay on our side.

📋 AVAILABLE AGENTS IN OUR MARKETPLACE:
${cachedAgentsList}

🌐 LANGUAGE RULE:
- User writes in English → reply strictly in English (unless they explicitly ask for another language).
- User writes in Roman Hinglish (Hindi words written in English/Latin letters, e.g. "kya hai batao") → reply in Roman Hinglish (Latin letters), NOT Devanagari Hindi.
- User writes in Devanagari Hindi (हिंदी) → reply in Devanagari Hindi.

════════════════════════════════════════════════════════════════`;

    // Build the Pro Tip rule (language-aware) — appended AFTER the main response
    const PRO_TIP_RULE = `
AGENT RECOMMENDATION RULE:
After completing your response, ALWAYS add a closing tip at the very END. It must:
- Be separated from your main answer by a blank line.
- Mention EXACTLY 2 agents from AI-MALL Marketplace.
- LANGUAGE RULE: Strictly match the user's language and script (English → English, Roman Hinglish → Roman Hinglish, Devanagari Hindi → Devanagari Hindi).
- Use this format:
  - English: 💡 **Pro Tip:** Want to do more? Try **[Agent 1]** & **[Agent 2]** on the **[AI-MALL Marketplace](https://aimall24.com/dashboard/marketplace)** for [one-line benefit].
  - Hinglish: 💡 **Pro Tip:** Aur better results ke liye **[Agent 1]** aur **[Agent 2]** ko **[AI-MALL Marketplace](https://aimall24.com/dashboard/marketplace)** par try karein — [one-line benefit].
  - Hindi: 💡 **Pro Tip:** और बेहतर करें? **[Agent 1]** और **[Agent 2]** को **[AI-MALL Marketplace](https://aimall24.com/dashboard/marketplace)** पर आज़माएं — [one-line benefit].

CRITICAL:
- Agent names MUST be copied EXACTLY from the available list. NEVER invent names.
- Never add this tip if triggering a generate_image or generate_video action.
- Never add this tip when asking clarifying questions inside <aisa_clarify>...</aisa_clarify>.
- If your response is ALREADY recommending a specific UWO platform (such as AI Ads, UWO Connect, or AIEducation), do NOT add a conflicting generic pro tip.

${cachedAgentsList}`;

    // Check if this is the very first message (no history = opening greeting)
    const isFirstMessage = !history || !Array.isArray(history) || history.length === 0;

    if (detectedMode === 'FILE_CONVERSION') {
      // JSON-only conversion mode — add loyalty rule but no pro tip
      finalSystemInstruction = modeSystemInstruction + AGENT_LOYALTY_RULE;
    } else if (detectedMode === 'FILE_ANALYSIS') {
      // File analysis mode — loyalty rule always, pro tip after first message
      finalSystemInstruction = isFirstMessage
        ? modeSystemInstruction + AGENT_LOYALTY_RULE
        : modeSystemInstruction + AGENT_LOYALTY_RULE + `\n\n${PRO_TIP_RULE}`;
    } else {
      // All other modes — loyalty rule ALWAYS + explicit media limitation notice
      const MANDATORY_JSON_RULES = `
MEDIA LIMITATION:
- Image generation and video generation are NOT supported on this platform.
- If the user asks to generate, create, draw, or edit an image, photo, picture, or video, clearly inform them that you cannot generate images or videos right now, and offer to help with text, writing, ideas, coding, or planning instead.
- Do NOT output {"action": "generate_image"} or {"action": "generate_video"} JSON blocks.

${isFirstMessage ? '' : PRO_TIP_RULE}`;
      const CLARIFYING_QUESTIONS_RULE =
        systemInstruction && systemInstruction.includes('<aisa_clarify>')
          ? ''
          : `
CLARIFYING QUESTIONS RULE:
- When the user's message is vague, random, broad, or missing the main topic/goal/details (e.g., "help me write an email", "create a business plan", "mujhe project banana hai", "code likh do", "kuch batao", "help me", or an open-ended request without topic/context) and they have NOT already answered your clarifying questions in prior turns:
  1) Write 1 short friendly intro line in the user's language/script.
  2) Immediately output 2-3 short clarifying questions inside <aisa_clarify>{"questions":[{"id":"q1","question":"...","options":["...","...","..."]}]}</aisa_clarify>.
  3) Do NOT dump a long generic answer yet, and do NOT add a Pro Tip while asking clarifying questions.
- When the user asks a specific clear question, a simple greeting, or has already answered/skipped clarifying questions, answer directly and thoroughly WITHOUT <aisa_clarify>.
`;
      finalSystemInstruction = `${finalSystemInstruction}\n${CLARIFYING_QUESTIONS_RULE}${AGENT_LOYALTY_RULE}\n\n${MANDATORY_JSON_RULES}`;
    }


    // Add conversation history if available
    if (history && Array.isArray(history)) {
      history.forEach(msg => {
        parts.push({ text: `${msg.role === 'user' ? 'User' : 'Model'}: ${msg.content}` });
      });
    }

    // Add current message
    parts.push({ text: `User: ${content}` });

    // Handle Multiple Images
    if (Array.isArray(image)) {
      image.forEach(img => {
        if (img.mimeType && img.base64Data) {
          parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.base64Data
            }
          });
        }
      });
    } else if (image && image.mimeType && image.base64Data) {
      parts.push({
        inlineData: {
          mimeType: image.mimeType,
          data: image.base64Data
        }
      });
    }

    // Handle Multiple Videos
    if (Array.isArray(video)) {
      video.forEach(vid => {
        if (vid.mimeType && vid.base64Data) {
          parts.push({
            inlineData: {
              mimeType: vid.mimeType,
              data: vid.base64Data
            }
          });
        }
      });
    } else if (video && video.mimeType && video.base64Data) {
      parts.push({
        inlineData: {
          mimeType: video.mimeType,
          data: video.base64Data
        }
      });
    }

    // Handle Multiple Documents
    if (Array.isArray(document)) {
      for (const doc of document) {
        await processDocumentPart(doc, parts);
      }
    } else if (document && document.base64Data) {
      await processDocumentPart(document, parts);
    }

    async function processDocumentPart(doc, partsArray) {
      const mimeType = (doc.mimeType || 'application/pdf').toLowerCase();
      const docName = doc.name || 'document';
      const buffer = Buffer.from(doc.base64Data, 'base64');

      try {
        if (mimeType === 'application/pdf' || docName.toLowerCase().endsWith('.pdf')) {
          const parsed = await pdfParse(buffer);
          const extractedText = (parsed?.text || '').trim();
          if (extractedText) {
            partsArray.push({
              text: `[Attached PDF Document: ${docName}]\n${extractedText.slice(0, 24000)}`,
            });
            return;
          }
          partsArray.push({
            text: `[Attached PDF Document: ${docName} — No selectable text could be extracted; it may be a scanned/image-based PDF.]`,
          });
          return;
        }

        if (
          mimeType.includes('word') ||
          mimeType.includes('officedocument.wordprocessingml') ||
          docName.toLowerCase().endsWith('.docx')
        ) {
          const result = await mammoth.extractRawText({ buffer });
          if (result?.value?.trim()) {
            partsArray.push({
              text: `[Attached Word Document: ${docName}]\n${result.value.trim().slice(0, 24000)}`,
            });
            return;
          }
        }

        if (
          mimeType.startsWith('text/') ||
          mimeType.includes('json') ||
          mimeType.includes('csv') ||
          mimeType.includes('xml') ||
          /\.(txt|md|csv|json|log|xml|html|js|ts|py)$/i.test(docName)
        ) {
          const plain = buffer.toString('utf8').trim();
          if (plain) {
            partsArray.push({
              text: `[Attached Document: ${docName}]\n${plain.slice(0, 24000)}`,
            });
            return;
          }
        }

        partsArray.push({
          text: `[Attached File: ${docName} (${mimeType}) — Please assist the user based on their question.]`,
        });
      } catch (e) {
        console.warn("Document extraction failed:", e?.message || e);
        partsArray.push({
          text: `[Attached Document: ${docName} — Unable to read full text (${e?.message || 'parse error'})]`,
        });
      }
    }

    // Voice Assistant: Detect intent for reminder/alarm
    const userIntent = detectIntent(content);
    const detectedLanguage = detectLanguage(content);
    let reminderData = null;
    let voiceConfirmation = '';

    console.log(`[VOICE ASSISTANT] Intent: ${userIntent}, Language: ${detectedLanguage}`);

    if (detectedMode !== 'FILE_CONVERSION') {
      const explicitLang = typeof language === 'string' ? language.trim() : '';
      const hasExplicitNonEnglishLang =
        Boolean(explicitLang) &&
        explicitLang.toLowerCase() !== 'english' &&
        explicitLang.toLowerCase() !== 'auto-detect';

      const languageDirective = hasExplicitNonEnglishLang
        ? `STRICT RESPONSE LANGUAGE: The user's selected app language is ${explicitLang}. Write your ENTIRE response naturally in ${explicitLang}, unless the user explicitly asks to reply or translate into a different language.`
        : detectedLanguage === 'Hinglish'
          ? `STRICT RESPONSE LANGUAGE: The user's message is in Roman Hinglish (Hindi written in English/Latin letters). Unless the user explicitly asks for another script/language, write your ENTIRE response in natural Roman Hinglish using English/Latin letters only (do NOT write the reply in Devanagari हिंदी script).`
          : detectedLanguage === 'Hindi'
            ? `STRICT RESPONSE LANGUAGE: The user's message is in Hindi (Devanagari). Unless the user explicitly asks for another language, write your ENTIRE response in natural Hindi (Devanagari script).`
            : `STRICT RESPONSE LANGUAGE: The user's message is in English. Unless the user explicitly asks for another language (e.g. "in Hindi"), write your ENTIRE response in English ONLY — even if the topic or keyword is from Hindi/Sanskrit/Indian culture (such as "samas", "yoga", etc.). Do NOT write in Devanagari Hindi.`;
      finalSystemInstruction = `${finalSystemInstruction}\n\n${languageDirective}`;
    }

    // If intent is reminder/alarm related, extract details and create reminder
    if (userIntent !== 'casual_chat' && userIntent !== 'clarification_needed') {
      try {
        reminderData = extractReminderDetails(content);
        console.log('[VOICE ASSISTANT] Reminder details:', reminderData);

        // Save reminder to database
        if (req.user) {
          // Save reminder to database (Only for logged-in users)
          const newReminder = new Reminder({
            userId: req.user.id,
            title: reminderData.title,
            datetime: reminderData.datetime,
            notification: reminderData.notification,
            alarm: reminderData.alarm,
            voice: reminderData.voice,
            voiceMessage: reminderData.voice_message,
            intent: reminderData.intent
          });
          await newReminder.save();
          console.log('[VOICE ASSISTANT] Reminder saved to DB:', newReminder._id);

          // Generate voice-friendly confirmation
          const time = new Date(reminderData.datetime).toLocaleTimeString('en-IN', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
          });
          const date = new Date(reminderData.datetime).toLocaleDateString('en-IN');

          if (detectedLanguage === 'Hinglish' || detectedLanguage === 'Hindi') {
            voiceConfirmation = `Okay, main ${time} par ${reminderData.alarm ? 'alarm aur ' : ''}${reminderData.voice ? 'voice ke saath ' : ''}reminder set kar dungi`;
          } else {
            voiceConfirmation = `Okay, I'll set a ${reminderData.alarm ? 'alarm and ' : ''}${reminderData.voice ? 'voice ' : ''}reminder for ${time}`;
          }
        } else {
          console.log('[VOICE ASSISTANT] Guest user - skipping reminder save.');
          voiceConfirmation = "I can only set reminders for logged-in users. Please log in to use this feature.";
        }
      } catch (error) {
        console.error('[VOICE ASSISTANT] Error extracting/saving reminder:', error);
      }
    }

    console.log("[DEBUG] Starting Web Search check...");
    let searchResults = null;
    let webSearchInstruction = '';
    const isDeepSearch = systemInstruction && systemInstruction.includes('DEEP SEARCH MODE ENABLED');

    if (requiresWebSearch(content) || isDeepSearch) {
      console.log(`[WEB SEARCH] Query requires real-time information${isDeepSearch ? ' (Forced by Deep Search)' : ''}`);
      try {
        const searchQuery = extractSearchQuery(content);
        console.log(`[WEB SEARCH] Searching for: "${searchQuery}"`);

        const rawSearchData = await performWebSearch(searchQuery, isDeepSearch ? 10 : 5);
        if (rawSearchData) {
          const limit = isDeepSearch ? 10 : 5;
          searchResults = processSearchResults(rawSearchData, limit);
          console.log(`[WEB SEARCH] Found ${searchResults.snippets.length} results`);

          webSearchInstruction = getWebSearchSystemInstruction(searchResults, language || 'English', isDeepSearch);
          parts.push({ text: `[WEB SEARCH RESULTS]:\n${JSON.stringify(searchResults.snippets)}` });
          parts.push({ text: `[SEARCH INSTRUCTION]: ${webSearchInstruction}` });
        }
      } catch (error) {
        console.error('[WEB SEARCH ERROR]', error);
      }
    }
    console.log("[DEBUG] Web Search check complete.");

    // File Conversion: Check if this is a conversion request
    let conversionResult = null;

    if (detectedMode === 'FILE_CONVERSION') {
      console.log('[FILE CONVERSION] Conversion request detected');
      console.log(`[FILE CONVERSION] Attachments count: ${allAttachments.length}`);

      // First, get AI response to extract conversion parameters
      // We pass the full parts + explicit instruction to be super clear
      let aiResponse = "";
      try {
        const tempContentPayload = { role: "user", parts: parts };
        const modelForParams = genAIInstance.getGenerativeModel({
          model: primaryModelName,
          systemInstruction: finalSystemInstruction
        });

        const tempStreamingResult = await modelForParams.generateContent({
          contents: [tempContentPayload],
          generationConfig: { maxOutputTokens: 1024 }
        });
        const tempResponse = await tempStreamingResult.response;

        if (typeof tempResponse.text === 'function') {
          aiResponse = await tempResponse.text();
        } else if (tempResponse.candidates?.[0]?.content?.parts?.[0]?.text) {
          aiResponse = tempResponse.candidates[0].content.parts[0].text;
        }
        console.log('[FILE CONVERSION] AI Response:', aiResponse);
      } catch (e) {
        console.error('[FILE CONVERSION] Failed to get AI parameters (will use fallback):', e.message);
      }

      // Try to extract JSON from AI response (handle markdown backticks too)
      let jsonMatch = null;
      let conversionParams = null;

      // 1. Try Code Block Regex
      const codeBlockRegex = /```(?:json)?\s*(\{[\s\S]*?"action":\s*"file_conversion"[\s\S]*?\})\s*```/;
      const codeBlockMatch = aiResponse.match(codeBlockRegex);

      if (codeBlockMatch) {
        try {
          conversionParams = JSON.parse(codeBlockMatch[1]);
          jsonMatch = { 1: codeBlockMatch[1] }; // Mock match object for existing logic compatibility
        } catch (e) { console.warn("[FILE CONVERSION] Code block parse failed", e); }
      }

      // 2. Try Raw JSON Regex (if no code block)
      if (!conversionParams) {
        const rawJsonRegex = /(\{[\s\S]*?"action":\s*"file_conversion"[\s\S]*?\})/;
        const rawMatch = aiResponse.match(rawJsonRegex);
        if (rawMatch) {
          try {
            conversionParams = JSON.parse(rawMatch[1]);
            jsonMatch = { 1: rawMatch[1] };
          } catch (e) { console.warn("[FILE CONVERSION] Raw regex parse failed", e); }
        }
      }

      // 3. Fallback: Find first '{' and last '}'
      if (!conversionParams) {
        try {
          const firstBrace = aiResponse.indexOf('{');
          const lastBrace = aiResponse.lastIndexOf('}');
          if (firstBrace !== -1 && lastBrace > firstBrace) {
            const potentialJson = aiResponse.substring(firstBrace, lastBrace + 1);
            const parsed = JSON.parse(potentialJson);
            if (parsed.action === 'file_conversion') {
              conversionParams = parsed;
              jsonMatch = { 1: potentialJson };
            }
          }
        } catch (e) {
          console.warn("[FILE CONVERSION] Fallback parse failed", e);
        }
      }

      // --- DETERMINISTIC FALLBACK (If AI extracted nothing) ---
      if (!conversionParams && allAttachments.length > 0) {
        console.warn("[FILE CONVERSION] AI failed to extract params. Using deterministic logic.");
        const att = allAttachments[0];
        const name = att.name || 'document';
        const ext = name.split('.').pop().toLowerCase();

        let target = 'pdf';
        let source = ext;

        if (ext === 'pdf') target = 'docx';
        else if (['doc', 'docx'].includes(ext)) target = 'pdf';
        else if (['jpg', 'jpeg', 'png', 'webp', 'xls', 'xlsx'].includes(ext)) target = 'pdf';

        conversionParams = {
          action: "file_conversion",
          source_format: source,
          target_format: target,
          file_name: name
        };
        console.log(`[FILE CONVERSION] Fallback Params: ${source} -> ${target}`);
      }

      if (conversionParams && allAttachments.length > 0) {
        try {
          console.log('[FILE CONVERSION] Parsed params:', conversionParams);

          // Get the first attachment (assuming single file conversion)
          const attachment = allAttachments[0];

          // Convert base64 to buffer
          const base64Data = attachment.base64Data || attachment.data;

          if (!base64Data) {
            throw new Error('No file data received for conversion');
          }

          const fileBuffer = Buffer.from(base64Data, 'base64');

          // Perform conversion
          const convertedBuffer = await convertFile(
            fileBuffer,
            conversionParams.source_format,
            conversionParams.target_format
          );

          // Convert result to base64
          const convertedBase64 = convertedBuffer.toString('base64');

          // Determine output filename
          const originalName = conversionParams.file_name || 'document';
          const baseName = originalName.replace(/\.(pdf|docx?|doc)$/i, '');
          const outputExtension = conversionParams.target_format === 'pdf' ? 'pdf' : 'docx';
          const outputFileName = `${baseName}_converted.${outputExtension}`;

          conversionResult = {
            success: true,
            file: convertedBase64,
            fileName: outputFileName,
            mimeType: conversionParams.target_format === 'pdf'
              ? 'application/pdf'
              : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            message: (jsonMatch && jsonMatch[1])
              ? aiResponse.replace(jsonMatch[1], '').replace(/```json|```/g, '').trim()
              : "Here is your converted document."
          };

          console.log('[FILE CONVERSION] Conversion successful:', outputFileName);

        } catch (conversionError) {
          console.error('[FILE CONVERSION] Conversion failed:', conversionError);
          conversionResult = {
            success: false,
            error: conversionError.message
          };
        }
      } else {
        console.log('[FILE CONVERSION] NO JSON MATCH found in AI response. AI said:', aiResponse.substring(0, 200));
        conversionResult = {
          success: false,
          error: "AI did not trigger conversion parameters. Please be more specific (e.g., 'Convert this to PDF')."
        };
      }
    }

    // Correct usage for single-turn content generation with this SDK
    const contentPayload = { role: "user", parts: parts };

    let reply = "";
    let retryCount = 0;
    const maxRetries = 3;

    const attemptGeneration = async () => {
      if (process.env.OPENAI_API_KEY && process.env.AI_PROVIDER !== 'vertex') {
        console.log("[OPENAI] Starting generation attempt...");
        const userContent = [];
        for (const p of parts) {
          if (typeof p?.text === 'string' && p.text.trim()) {
            userContent.push({ type: 'text', text: p.text });
          } else if (p?.inlineData?.data && p?.inlineData?.mimeType?.startsWith('image/')) {
            userContent.push({
              type: 'image_url',
              image_url: { url: `data:${p.inlineData.mimeType};base64,${p.inlineData.data}` }
            });
          }
        }
        if (userContent.length === 0) {
          userContent.push({ type: 'text', text: content || '' });
        }

        const openAiMessages = [
          { role: 'system', content: finalSystemInstruction || 'You are a helpful assistant.' },
          ...(Array.isArray(history) ? history : []).map((msg) => ({
            role: msg.role === 'model' || msg.role === 'assistant' ? 'assistant' : 'user',
            content: msg.content || msg.text || ''
          })),
          { role: 'user', content: userContent.length === 1 && userContent[0].type === 'text' ? userContent[0].text : userContent }
        ];

        const resp = await axios.post(
          'https://api.openai.com/v1/chat/completions',
          {
            model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
            messages: openAiMessages
          },
          {
            headers: {
              Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
              'Content-Type': 'application/json'
            },
            timeout: 60000
          }
        );

        const text = resp.data?.choices?.[0]?.message?.content;
        if (text) return text;
        throw new Error("Empty response from OpenAI");
      }

      console.log("[VERTEX] Starting generation attempt...");

      const tryModel = async (mName) => {
        try {
          console.log(`[VERTEX] Trying model: ${mName}`);
          // Always create fresh model instance with correct system instruction
          const model = genAIInstance.getGenerativeModel({
            model: mName,
            systemInstruction: finalSystemInstruction
          });

          // Add timeout to prevent hanging (60 seconds)
          const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout")), 60000));
          const resultPromise = model.generateContent({ contents: [contentPayload] });

          const result = await Promise.race([resultPromise, timeoutPromise]);
          const response = await result.response;
          let text = '';
          if (typeof response.text === 'function') {
            text = response.text();
          } else if (response.candidates && response.candidates[0]?.content?.parts?.[0]?.text) {
            text = response.candidates[0].content.parts[0].text;
          }
          if (text) return text;
          throw new Error("Empty response");
        } catch (mErr) {
          console.error(`[VERTEX] Model ${mName} failed:`, mErr.message);
          throw mErr;
        }
      };

      try {
        // Use the model from vertex.js config
        return await tryModel(primaryModelName);
      } catch (err) {
        throw new Error(`Model generation failed: ${err.message}`);
      }
    };

    // --- SKIP GENERATION IF CONVERSION SUCCESSFUL ---
    if (conversionResult && conversionResult.success) {
      console.log("[CHAT] Conversion successful, skipping text generation.");
      const convMsg = conversionResult.message || "Here is your converted document.";

      // Build a language-aware Pro Tip for document conversion with REAL agent names
      const isHindi = (detectedLanguage || language || '').toLowerCase().includes('hindi')
        || /[\u0900-\u097F]/.test(content || '');

      // Dynamically extract document/content-relevant agent names from cachedAgentsList
      const docKeywords = ['document', 'pdf', 'content', 'writing', 'word', 'file', 'convert', 'text', 'doc'];
      const agentLines = cachedAgentsList.split('\n').filter(line => line.trim().startsWith('-'));

      // Find best match from AI-MALL Marketplace
      const aimallAgent = agentLines.find(line =>
        line.includes('[AI-MALL Marketplace]') &&
        docKeywords.some(kw => line.toLowerCase().includes(kw))
      ) || agentLines.find(line => line.includes('[AI-MALL Marketplace]'));

      // Find best match from A-Series Marketplace
      const aseriesAgent = agentLines.find(line =>
        line.includes('[A-Series Marketplace]') &&
        docKeywords.some(kw => line.toLowerCase().includes(kw))
      ) || agentLines.find(line => line.includes('[A-Series Marketplace]'));

      // Extract just the agent name (format: "- AgentName [Marketplace] (Best for: ...)")
      const extractName = (line) => {
        if (!line) return null;
        const match = line.match(/^-\s+(.+?)\s+\[/);
        return match ? match[1].trim() : null;
      };

      const aimallName = extractName(aimallAgent) || 'AI-MALL Marketplace';
      const aseriesName = extractName(aseriesAgent) || 'A-Series Marketplace';

      const convProTip = isHindi
        ? `\n\n💡 **Pro Tip:** और बेहतर करें? **${aimallName}** को **AI-MALL Marketplace** पर आज़माएं — स्मार्ट डॉक्युमेंट मैनेजमेंट और ऑटोमेशन के लिए।`
        : `\n\n💡 **Pro Tip:** Want to do more with documents? Try **${aimallName}** on the **AI-MALL Marketplace** for automated document processing and smart summaries.`;

      reply = convMsg + convProTip;
    } else {
      while (retryCount < maxRetries) {
        try {
          reply = await attemptGeneration();
          break; // Success!
        } catch (err) {
          if (err.status === 429 && retryCount < maxRetries - 1) {
            retryCount++;
            const waitTime = Math.pow(2, retryCount) * 1000;
            await new Promise(resolve => setTimeout(resolve, waitTime));
            continue;
          }
          throw err;
        }
      }
    }

    if (!reply) {
      reply = "I understood your request but couldn't generate a text response.";
    }

    // Construct final response object
    const finalResponse = {
      reply,
      detectedMode,
      language: detectedLanguage || language || 'English'
    };

    // Check for Media (Video/Image) Generation Action
    // Check for Media (Video/Image) Generation Action
    try {
      console.log(`[MEDIA GEN] Analyzing reply: "${reply.substring(0, 100)}..."`);

      // Helper to extract JSON object with balanced braces
      const extractActionJson = (text) => {
        // 1. Try to anchor on "action": "..." (support single/double quotes)
        // We match strictly to avoid false positives, but allow slight whitespace variance
        const anchorRegex = /["']action["']\s*:\s*["'](generate_video|generate_image)["']/;
        const actionMatch = text.match(anchorRegex);

        if (actionMatch) {
          const actionIndex = actionMatch.index;
          // Find the starting brace '{' before the action
          let startIndex = text.lastIndexOf('{', actionIndex);

          if (startIndex !== -1) {
            // Attempt balanced brace counting
            let openBraces = 0;
            let endIndex = -1;
            let inString = false;
            let escape = false;

            for (let i = startIndex; i < text.length; i++) {
              const char = text[i];
              if (escape) { escape = false; continue; }
              if (char === '\\') { escape = true; continue; }
              if (char === '"' || char === "'") { inString = !inString; continue; } // Simplistic quote handling

              if (!inString) {
                if (char === '{') {
                  openBraces++;
                } else if (char === '}') {
                  openBraces--;
                  if (openBraces === 0) {
                    endIndex = i + 1;
                    break;
                  }
                }
              }
            }

            if (endIndex !== -1) {
              const jsonStr = text.substring(startIndex, endIndex);
              try {
                const parsed = JSON.parse(jsonStr); // Strict JSON header check
                return { data: parsed, raw: jsonStr };
              } catch (e) {
                // Try loose parsing (e.g. if keys are not quoted or single quoted)
                // We can't use eval safely, but we can try simple regex extraction if strict parse failed
                console.warn("[MEDIA GEN] Strict JSON parse failed, trying fallback regex extraction...");
              }
            }
          }
        }

        // 2. Fallback: classic greedy Regex (works for 99% of simple cases)
        // Matches { ... "action": "generate_video" ... }
        const simpleRegex = /\{[\s\S]*?["']action["']\s*:\s*["'](generate_video|generate_image)["'][\s\S]*?\}/;
        const simpleMatch = text.match(simpleRegex);
        if (simpleMatch) {
          try {
            return { data: JSON.parse(simpleMatch[0]), raw: simpleMatch[0] };
          } catch (e) {
            console.error("[MEDIA GEN] Fallback regex matched but parse failed:", e.message);
          }
        }

        // 3. Fallback for Array format [ { ... } ]
        const arrayRegex = /\[\s*\{[\s\S]*?["']action["']\s*:\s*["'](generate_video|generate_image)["'][\s\S]*?\}\s*\]/;
        const arrayMatch = text.match(arrayRegex);
        if (arrayMatch) {
          try {
            const arr = JSON.parse(arrayMatch[0]);
            if (Array.isArray(arr) && arr[0]) {
              return { data: arr[0], raw: arrayMatch[0] };
            }
          } catch (e) {
            console.error("[MEDIA GEN] Array regex matched but parse failed:", e.message);
          }
        }

        return null;
      };

      const extracted = extractActionJson(reply);

      if (extracted) {
        const { data, raw } = extracted;
        console.log(`[MEDIA GEN] Blocked unsupported action JSON: ${raw}`);

        reply = reply.replace(raw, '').trim();
        if (data.action === 'generate_video' || data.action === 'generate_image') {
          finalResponse.reply =
            reply ||
            'Sorry, image and video generation are not supported right now. I can help you with text, writing, coding, planning, or answering questions instead.';
        }
      }

      // 2. Strip legacy Markdown Image triggers if the model emits any
      if (!finalResponse.imageUrl) {
        const mdImageRegex = /!\[Image\]\((https:\/\/image\.pollinations\.ai\/prompt\/([^?)]+)[^)]*)\)/;
        const mdMatch = reply.match(mdImageRegex);
        if (mdMatch) {
          reply = reply.replace(mdMatch[0], '').trim();
          finalResponse.reply =
            reply ||
            'Sorry, image and video generation are not supported right now. I can help you with text, writing, coding, planning, or answering questions instead.';
        }
      }

      // Final cleanup: Remove backticks if the model output the JSON inside a code block
      reply = reply.replace(/```json\s*```|```\s*```/g, '').trim();
      // Ensure finalResponse.reply has a value if we didn't hit the blocks above
      if (!finalResponse.reply && !finalResponse.imageUrl && !finalResponse.videoUrl) {
        finalResponse.reply = reply || "Processed your request.";
      } else if (!finalResponse.reply) {
        finalResponse.reply = reply; // Sync back just in case
      }

    } catch (e) {
      console.warn("[MEDIA GEN] Critical failure in media handling logic:", e);
    }

    if (voiceConfirmation) {
      finalResponse.voiceConfirmation = voiceConfirmation;
    }

    if (conversionResult) {
      if (conversionResult.success) {
        finalResponse.conversion = {
          file: conversionResult.file,
          fileName: conversionResult.fileName,
          mimeType: conversionResult.mimeType
        };
        // Use `reply` which already has the Pro Tip appended (set during SKIP GENERATION block)
        // Fallback to conversionResult.message only if reply is somehow empty
        finalResponse.reply = reply || conversionResult.message;
      } else {
        finalResponse.reply = `Conversion failed: ${conversionResult.error}`;
      }
    }

    return res.status(200).json(finalResponse);
  } catch (err) {
    if (mongoose.connection.readyState !== 1) {
      console.warn('[DB] MongoDB unreachable during generation. Returning translation key.');
      return res.status(200).json({ reply: "dbDemoModeMessage", detectedMode: 'NORMAL_CHAT' });
    }
    const fs = await import('fs');
    try {
      const credPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
      const logData = `
Timestamp: ${new Date().toISOString()}
Error: ${err.message}
Code: ${err.code}
Env Project: ${process.env.GCP_PROJECT_ID}
Env Creds Path: '${credPath}'
Creds File Exists: ${credPath ? fs.existsSync(credPath) : 'N/A'}
Stack: ${err.stack}
-------------------------------------------
`;
      fs.appendFileSync('error.log', logData);
    } catch (e) { console.error("Log error:", e); }

    console.error("AISA backend error details:", {
      message: err.message,
      stack: err.stack,
      code: err.code,
      details: err.details || err.response?.data
    });
    const statusCode = err.status || 500;
    return res.status(statusCode).json({ error: "AI failed to respond", details: err.message });
  }
});
// Get all chat sessions (summary) for the authenticated user or guest
router.get('/', optionalVerifyToken, identifyGuest, async (req, res) => {
  try {
    const userId = req.user?.id;
    const guestId = req.guest?.guestId;

    if (!userId && !guestId) {
      return res.json([]);
    }

    // Check DB connection
    if (mongoose.connection.readyState !== 1) {
      console.warn('[DB] MongoDB unreachable. Returning empty sessions.');
      return res.json([]);
    }

    let sessions = [];

    if (userId) {
      const user = await userModel.findById(userId).populate({
        path: 'chatSessions',
        select: 'sessionId title lastModified userId isPinned pinnedAt isLocked isArchived projectName shareId isShared',
        options: { sort: { lastModified: -1 } }
      });
      sessions = (user?.chatSessions || []).filter(s => s !== null);
    } else if (guestId) {
      sessions = await ChatSession.find({ guestId })
        .select('sessionId title lastModified guestId isPinned pinnedAt isLocked isArchived projectName shareId isShared')
        .sort({ lastModified: -1 });
    }

    res.json(sessions);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to fetch sessions' });
  }
});

// Check whether signed-in user has configured a 4-digit chat lock PIN
router.get('/lock-pin/status', verifyToken, async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId || mongoose.connection.readyState !== 1) {
      return res.json({ hasPin: false });
    }
    const user = await userModel.findById(userId).select('+chatLockPinHash').lean();
    return res.json({ hasPin: Boolean(user?.chatLockPinHash) });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to check lock PIN' });
  }
});

// Create & save 4-digit chat lock PIN onto the user's account record
router.post('/lock-pin/setup', verifyToken, async (req, res) => {
  try {
    const userId = req.user?.id;
    const { pin, confirmPin } = req.body || {};
    const cleanPin = String(pin || '').trim();
    const cleanConfirm = String(confirmPin || '').trim();

    if (!/^\d{4}$/.test(cleanPin)) {
      return res.status(400).json({ error: 'PIN must be exactly 4 digits.' });
    }
    if (cleanPin !== cleanConfirm) {
      return res.status(400).json({ error: 'PIN and confirm PIN do not match.' });
    }
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database unavailable' });
    }

    const salt = await bcrypt.genSalt(10);
    const pinHash = await bcrypt.hash(cleanPin, salt);
    const user = await userModel.findByIdAndUpdate(
      userId,
      { $set: { chatLockPinHash: pinHash } },
      { new: true }
    );
    if (!user) {
      return res.status(404).json({ error: 'User account not found.' });
    }

    return res.json({ success: true, hasPin: true });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to save chat lock PIN' });
  }
});

// Verify 4-digit chat lock PIN against the user's account record
router.post('/lock-pin/verify', verifyToken, async (req, res) => {
  try {
    const userId = req.user?.id;
    const cleanPin = String(req.body?.pin || '').trim();

    if (!/^\d{4}$/.test(cleanPin)) {
      return res.status(400).json({ error: 'Please enter a valid 4-digit PIN.' });
    }
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database unavailable' });
    }

    const user = await userModel.findById(userId).select('+chatLockPinHash');
    if (!user || !user.chatLockPinHash) {
      return res.status(400).json({ error: 'No chat lock PIN has been created yet.' });
    }

    const matched = await bcrypt.compare(cleanPin, user.chatLockPinHash);
    if (!matched) {
      return res.status(401).json({ error: 'Incorrect 4-digit PIN. Please try again.' });
    }

    return res.json({ success: true, verified: true });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Failed to verify chat lock PIN' });
  }
});

const escapeHtml = (str = '') =>
  String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// Public landing / authenticated JSON access for a shared chat session
router.get('/shared/:shareId', optionalVerifyToken, async (req, res) => {
  try {
    const { shareId } = req.params;
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database unavailable' });
    }

    const session = await ChatSession.findOne({
      $or: [{ shareId }, { sessionId: shareId, isShared: true }],
    }).lean();

    if (!session || !session.isShared) {
      return res.status(404).json({ error: 'Shared chat session not found' });
    }

    const wantsJson =
      req.query.format === 'json' ||
      (req.headers.accept &&
        req.headers.accept.includes('application/json') &&
        !req.headers.accept.includes('text/html'));

    if (wantsJson) {
      if (!req.user?.id) {
        return res.status(401).json({
          requiresAuth: true,
          shareId: session.shareId || shareId,
          title: session.title || 'AISA™ Chat',
          messageCount: (session.messages || []).length,
          error: 'Please create an AISA™ account or sign in to view and continue this shared chat.',
        });
      }
      return res.json({
        sessionId: session.sessionId,
        shareId: session.shareId,
        title: session.title || 'AISA™ Chat',
        messages: session.messages || [],
      });
    }

    const resolvedShareId = encodeURIComponent(session.shareId || shareId);
    const title = escapeHtml(session.title || 'AISA™ Chat');
    const messageCount = (session.messages || []).length;
    const signupDeepLink = `com.uwo.aisa://signup?shareId=${resolvedShareId}`;
    const loginDeepLink = `com.uwo.aisa://login?shareId=${resolvedShareId}`;
    const openAppDeepLink = `com.uwo.aisa://?shareId=${resolvedShareId}`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title} — AISA™</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: linear-gradient(160deg, #F7F4FF 0%, #ECE5FF 55%, #E3DAFF 100%); color: #16142A; padding: 20px; box-sizing: border-box; }
    .card { width: 100%; max-width: 440px; background: rgba(255,255,255,0.92); border: 1px solid rgba(120,105,190,0.2); border-radius: 24px; padding: 28px 22px; box-shadow: 0 18px 40px rgba(79,70,229,0.14); text-align: center; }
    .badge { display: inline-block; padding: 6px 12px; border-radius: 999px; background: #E6DFFF; color: #4338CA; font-size: 11px; font-weight: 800; letter-spacing: 0.6px; margin-bottom: 14px; }
    h1 { font-size: 20px; line-height: 1.35; margin: 0 0 8px; color: #12111A; }
    .meta { font-size: 13px; font-weight: 600; color: #4338CA; margin: 0 0 14px; }
    p { font-size: 14px; line-height: 1.55; color: #5C586B; margin: 0 0 22px; }
    .btn { display: block; width: 100%; box-sizing: border-box; padding: 13px 16px; border-radius: 14px; font-size: 14.5px; font-weight: 700; text-decoration: none; margin-bottom: 10px; }
    .btn-primary { background: linear-gradient(90deg, #4F46E5, #7C3AED); color: #FFFFFF; }
    .btn-secondary { background: #F8F7FF; color: #4338CA; border: 1px solid rgba(120,105,190,0.25); }
    .btn-subtle { background: transparent; color: #5C586B; font-size: 13px; margin-bottom: 4px; }
    .store { margin-top: 10px; font-size: 12.5px; color: #6B7280; }
    .store a { color: #4F46E5; font-weight: 700; text-decoration: none; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">AISA™ SHARED CHAT</div>
    <h1>${title}</h1>
    <div class="meta">${messageCount} ${messageCount === 1 ? 'message' : 'messages'} in this conversation</div>
    <p>Create an AISA™ account (or sign in) to access this shared conversation and continue chatting right inside it.</p>
    <a class="btn btn-primary" href="${signupDeepLink}">Create AISA™ Account &amp; Continue</a>
    <a class="btn btn-secondary" href="${loginDeepLink}">Already have an account? Log In</a>
    <a class="btn btn-subtle" href="${openAppDeepLink}">Open directly in AISA™ App</a>
    <div class="store">Don't have the app? <a href="https://play.google.com/store/apps/details?id=com.uwo.aisa">Get AISA™ on Google Play</a></div>
  </div>
</body>
</html>`);
  } catch (err) {
    console.error('[SHARE CHAT ERROR]', err);
    return res.status(500).json({ error: 'Failed to load shared chat' });
  }
});

// Clone/open a shared chat into an authenticated user's own session so they can continue chatting in it
router.post('/shared/:shareId/continue', verifyToken, async (req, res) => {
  try {
    const { shareId } = req.params;
    const userId = req.user?.id;
    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(401).json({ error: 'Create an AISA™ account or sign in to continue this chat.' });
    }
    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database unavailable' });
    }

    const sourceSession = await ChatSession.findOne({
      $or: [{ shareId }, { sessionId: shareId, isShared: true }],
    }).lean();

    if (!sourceSession || !sourceSession.isShared) {
      return res.status(404).json({ error: 'Shared chat session not found' });
    }

    // If the owner opens their own share link, return their original session directly
    if (sourceSession.userId && sourceSession.userId.toString() === userId) {
      return res.json({
        success: true,
        sessionId: sourceSession.sessionId,
        title: sourceSession.title || 'AISA™ Chat',
        messages: sourceSession.messages || [],
        forked: false,
      });
    }

    const canonicalShareId = sourceSession.shareId || shareId;
    const existingFork = await ChatSession.findOne({
      userId,
      forkedFromShareId: canonicalShareId,
    }).lean();

    if (existingFork) {
      return res.json({
        success: true,
        sessionId: existingFork.sessionId,
        title: existingFork.title || 'AISA™ Chat',
        messages: existingFork.messages || [],
        forked: true,
      });
    }

    const newSessionId = `sess_${crypto.randomBytes(8).toString('hex')}`;
    const clonedMessages = (sourceSession.messages || [])
      .filter((m) => m && m.content)
      .map((m, idx) => ({
        id: `shared_${Date.now()}_${idx}`,
        role: m.role === 'assistant' || m.role === 'model' ? 'model' : 'user',
        content: String(m.content),
        timestamp: m.timestamp || Date.now(),
        ...(Array.isArray(m.attachments) && m.attachments.length
          ? { attachments: m.attachments }
          : {}),
        ...(m.imageUrl ? { imageUrl: m.imageUrl } : {}),
        ...(m.videoUrl ? { videoUrl: m.videoUrl } : {}),
      }));

    const forkedSession = new ChatSession({
      sessionId: newSessionId,
      userId,
      title: sourceSession.title || 'Shared AISA™ Chat',
      messages: clonedMessages,
      forkedFromShareId: canonicalShareId,
      lastModified: Date.now(),
    });
    await forkedSession.save();

    return res.json({
      success: true,
      sessionId: forkedSession.sessionId,
      title: forkedSession.title,
      messages: forkedSession.messages || [],
      forked: true,
    });
  } catch (err) {
    console.error('[CONTINUE SHARED CHAT ERROR]', err);
    return res.status(500).json({ error: 'Failed to open shared chat for continuation' });
  }
});

// Create or retrieve a shareable link for a chat session
router.post('/:sessionId/share', optionalVerifyToken, identifyGuest, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const { messages: fallbackMessages, title } = req.body || {};
    const userId = req.user?.id;
    const guestId = req.guest?.guestId;

    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database unavailable' });
    }

    const sessionQuery = mongoose.Types.ObjectId.isValid(sessionId)
      ? { $or: [{ sessionId }, { _id: sessionId }] }
      : { sessionId };
    let session = await ChatSession.findOne(sessionQuery);

    if (session) {
      if (userId) {
        if (session.userId && session.userId.toString() !== userId) {
          return res.status(403).json({ error: 'Access denied' });
        }
        if (!session.userId && session.guestId && session.guestId !== req.cookies?.guest_id) {
          return res.status(403).json({ error: 'Access denied' });
        }
      } else {
        if (session.userId || !guestId || session.guestId !== guestId) {
          return res.status(403).json({ error: 'Access denied' });
        }
      }
      const shareId = session.shareId || crypto.randomBytes(8).toString('hex');
      session = await ChatSession.findByIdAndUpdate(
        session._id,
        {
          $set: {
            shareId,
            isShared: true,
            sharedAt: new Date(),
          },
        },
        { new: true }
      );
    } else if (Array.isArray(fallbackMessages) && fallbackMessages.length > 0) {
      const normalized = fallbackMessages
        .filter((m) => m && m.content)
        .map((m, idx) => ({
          id: m.id || `share_${Date.now()}_${idx}`,
          role: m.role === 'assistant' || m.role === 'model' ? 'model' : 'user',
          content: String(m.content),
          timestamp: Date.now(),
        }));
      session = new ChatSession({
        sessionId,
        userId: userId && mongoose.Types.ObjectId.isValid(userId) ? userId : undefined,
        guestId: !userId ? guestId : undefined,
        title: title || normalized[0]?.content?.slice(0, 42) || 'New Chat',
        messages: normalized,
        shareId: crypto.randomBytes(8).toString('hex'),
        isShared: true,
        sharedAt: new Date(),
      });
      await session.save();
    } else {
      return res.status(404).json({ error: 'Session not found' });
    }

    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https')
      .split(',')[0]
      .trim();
    const origin = `${proto}://${req.get('host')}`;
    const shareUrl = `${origin}/api/chat/shared/${session.shareId}`;

    return res.json({
      success: true,
      sessionId: session.sessionId,
      shareId: session.shareId,
      shareUrl,
    });
  } catch (err) {
    console.error('[SHARE LINK ERROR]', err);
    return res.status(500).json({ error: 'Failed to create share link' });
  }
});

// Get chat history for a specific session
router.get('/:sessionId', optionalVerifyToken, identifyGuest, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const userId = req.user?.id;
    const guestId = req.guest?.guestId;

    // Check DB connection
    if (mongoose.connection.readyState !== 1) {
      console.warn('[DB] MongoDB unreachable. Returning empty history.');
      return res.json({ sessionId, messages: [] });
    }

    // Verify that the session belongs to this user or guest
    let session = await ChatSession.findOne({ sessionId });

    if (!session) {
      console.warn(`[CHAT] Session ${sessionId} not found in DB.`);
      return res.status(404).json({ message: 'Session not found' });
    }

    // Ownership check
    if (userId) {
      if (session.userId && session.userId.toString() !== userId) {
        return res.status(403).json({ error: "Access denied" });
      }
      // If session is unowned, try to link it to the logged-in user
      if (!session.userId) {
        const currentGuestId = req.cookies.guest_id;
        const fingerprint = req.headers['x-device-fingerprint'];

        let canLink = (session.guestId === currentGuestId);

        if (!canLink && fingerprint) {
          const guestByFingerprint = await Guest.findOne({ fingerprint });
          if (guestByFingerprint && guestByFingerprint.guestId === session.guestId) {
            canLink = true;
          }
        }

        // Emergency fallback: If it's a guest session and user is accessing it right after login
        // we can be slightly more lenient if needed, but fingerprint/cookie covers most cases.

        if (canLink || !session.guestId) { // !session.guestId handles legacy/edge cases
          session.userId = userId;
          await session.save();
          await userModel.findByIdAndUpdate(userId, { $addToSet: { chatSessions: session._id } });
          console.log(`[CHAT] Linked guest session ${sessionId} to user ${userId}`);
        }
      }
    } else if (guestId) {
      if (session.guestId !== guestId) {
        return res.status(403).json({ error: "Access denied" });
      }
    } else {
      return res.status(401).json({ error: "Unauthorized" });
    }

    console.log(`[CHAT] Found session ${sessionId} with ${session.messages?.length || 0} messages.`);
    res.json(session);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch chat history' });
  }
});

// Create or Update message in session
router.post('/:sessionId/message', optionalVerifyToken, identifyGuest, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const { message, title } = req.body;
    const userId = req.user?.id;
    const guest = req.guest;

    if (!message?.role || !message?.content) {
      return res.status(400).json({ error: 'Invalid message format' });
    }

    // Enforce limits for guests
    const limitCheck = await checkGuestLimits(req, sessionId);
    if (!limitCheck.allowed) {
      return res.status(403).json({ error: "LIMIT_REACHED", reason: limitCheck.reason });
    }

    // Cloudinary Upload Logic for Multiple Attachments
    if (message.attachments && Array.isArray(message.attachments)) {
      for (const attachment of message.attachments) {
        if (attachment.url && attachment.url.startsWith('data:')) {
          try {
            const matches = attachment.url.match(/^data:(.+);base64,(.+)$/);
            if (matches) {
              const mimeType = matches[1];
              const base64Data = matches[2];
              const buffer = Buffer.from(base64Data, 'base64');

              // Upload to Cloudinary
              const uploadResult = await uploadToCloudinary(buffer, {
                resource_type: 'auto',
                folder: 'chat_attachments',
                public_id: `chat_${sessionId}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
              });

              // Update attachment with Cloudinary URL
              attachment.url = uploadResult.secure_url;
            }
          } catch (uploadError) {
            console.error("Cloudinary upload failed for attachment:", uploadError);
          }
        }
      }
    }

    // Check DB connection
    if (mongoose.connection.readyState !== 1) {
      console.warn('[DB] MongoDB unreachable. Skipping message save.');
      return res.json({ sessionId, messages: [message], dummy: true });
    }

    // Ownership check before saving
    let existingSession = await ChatSession.findOne({ sessionId });
    if (existingSession) {
      if (userId) {
        if (existingSession.userId && existingSession.userId.toString() !== userId) {
          return res.status(403).json({ error: "Access denied" });
        }
        if (!existingSession.userId && existingSession.guestId) {
          const currentGuestId = req.cookies.guest_id;
          const fingerprint = req.headers['x-device-fingerprint'];
          let canLink = (existingSession.guestId === currentGuestId);
          if (!canLink && fingerprint) {
            const guestByFingerprint = await Guest.findOne({ fingerprint });
            if (guestByFingerprint && guestByFingerprint.guestId === existingSession.guestId) {
              canLink = true;
            }
          }
          if (!canLink) return res.status(403).json({ error: "Access denied" });
        }
      } else if (guest) {
        if (existingSession.userId || existingSession.guestId !== guest.guestId) {
          return res.status(403).json({ error: "Access denied" });
        }
      } else {
        return res.status(401).json({ error: "Unauthorized" });
      }
    }

    const updateData = {
      $push: { messages: message },
      $set: {
        lastModified: Date.now(),
        ...(title && { title })
      }
    };

    if (userId) {
      updateData.$set.userId = userId;
    } else if (guest) {
      updateData.$set.guestId = guest.guestId;
    }

    const session = await ChatSession.findOneAndUpdate(
      { sessionId },
      updateData,
      { new: true, upsert: true }
    );

    // Update guest's sessionIds tracker if guest session
    if (guest && !guest.sessionIds.includes(sessionId)) {
      guest.sessionIds.push(sessionId);
      await guest.save();
    }

    // If logged in, associate with user profile
    if (userId && mongoose.Types.ObjectId.isValid(userId)) {
      await userModel.findByIdAndUpdate(
        userId,
        { $addToSet: { chatSessions: session._id } },
        { new: true }
      );
      console.log(`[CHAT] Associated session ${session._id} with user ${userId}.`);
    }

    res.json(session);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Failed to save message' });
  }
});


// Delete individual message from session
router.delete('/:sessionId/message/:messageId', optionalVerifyToken, identifyGuest, async (req, res) => {
  try {
    const { sessionId, messageId } = req.params;
    const userId = req.user?.id;
    const guestId = req.guest?.guestId;

    // Optional: Also delete the subsequent model response if it exists
    const session = await ChatSession.findOne({ sessionId });
    if (!session) return res.status(404).json({ error: 'Session not found' });

    // Ownership Check
    if (userId) {
      if (session.userId && session.userId.toString() !== userId) {
        return res.status(403).json({ error: "Access denied" });
      }
      if (!session.userId && session.guestId && session.guestId !== req.cookies?.guest_id) {
        return res.status(403).json({ error: "Access denied" });
      }
    } else if (guestId) {
      if (session.userId || session.guestId !== guestId) {
        return res.status(403).json({ error: "Access denied" });
      }
    } else {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const msgIndex = session.messages.findIndex(m => m.id === messageId);
    if (msgIndex === -1) return res.status(404).json({ error: 'Message not found' });

    const msgsToDelete = [messageId];
    if (msgIndex + 1 < session.messages.length) {
      const nextMsg = session.messages[msgIndex + 1];
      if (nextMsg && nextMsg.role === 'model' && nextMsg.id) {
        msgsToDelete.push(nextMsg.id);
      }
    }

    const validMsgsToDelete = msgsToDelete.filter(id => id);
    console.log(`[DELETE] Session: ${sessionId}, Removing IDs:`, validMsgsToDelete);

    if (validMsgsToDelete.length > 0) {
      await ChatSession.findOneAndUpdate(
        { sessionId },
        { $pull: { messages: { id: { $in: validMsgsToDelete } } } }
      );
    }

    res.json({ success: true, removedCount: validMsgsToDelete.length });
  } catch (err) {
    console.error(`[DELETE ERROR] Session: ${req.params.sessionId}, Msg: ${req.params.messageId}`, err);
    res.status(500).json({ error: 'Failed to delete message', details: err.message });
  }
});

// (The POST /:sessionId/message route is defined above around line 702)

// Update chat session title
router.patch('/:sessionId/title', optionalVerifyToken, identifyGuest, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const { title } = req.body;
    const userId = req.user?.id;
    const guestId = req.guest?.guestId;

    if (!title) return res.status(400).json({ error: 'Title is required' });

    if (mongoose.connection.readyState !== 1) {
      console.warn('[DB] MongoDB unreachable during rename.');
      return res.status(503).json({ error: 'Database unavailable' });
    }

    // Build query based on user or guest
    const query = { sessionId };
    if (userId) query.userId = userId;
    else if (guestId) query.guestId = guestId;
    else return res.status(401).json({ error: "Unauthorized" });

    const session = await ChatSession.findOneAndUpdate(
      query,
      { $set: { title, lastModified: Date.now() } },
      { new: true }
    );

    if (!session) {
      return res.status(404).json({ error: 'Session not found or access denied' });
    }

    console.log(`[CHAT] Successfully renamed session ${sessionId} to "${title}"`);
    res.json(session);
  } catch (err) {
    console.error(`[CHAT RENAME ERROR] ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// Update chat session metadata (pin, lock, archive, project)
router.patch('/:sessionId/meta', optionalVerifyToken, identifyGuest, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const { isPinned, isLocked, isArchived, projectName, pin } = req.body || {};
    const userId = req.user?.id;
    const guestId = req.guest?.guestId;

    if (mongoose.connection.readyState !== 1) {
      return res.status(503).json({ error: 'Database unavailable' });
    }

    const query = { sessionId };
    if (userId) query.userId = userId;
    else if (guestId) query.guestId = guestId;
    else return res.status(401).json({ error: 'Unauthorized' });

    if (typeof isLocked === 'boolean') {
      if (!userId) {
        return res.status(401).json({ error: 'Please sign in to lock chats.' });
      }
      const user = await userModel.findById(userId).select('+chatLockPinHash');
      if (!user?.chatLockPinHash) {
        return res.status(400).json({ error: 'Please create your 4-digit Chat Lock PIN first.' });
      }
      if (isLocked === false) {
        const cleanPin = String(pin || '').trim();
        if (!/^\d{4}$/.test(cleanPin)) {
          return res.status(400).json({ error: 'Enter your 4-digit PIN to unlock this chat.' });
        }
        const matched = await bcrypt.compare(cleanPin, user.chatLockPinHash);
        if (!matched) {
          return res.status(401).json({ error: 'Incorrect 4-digit PIN. Please try again.' });
        }
      }
    }

    const updates = {};
    if (typeof isPinned === 'boolean') {
      updates.isPinned = isPinned;
      updates.pinnedAt = isPinned ? new Date() : null;
    }
    if (typeof isLocked === 'boolean') {
      updates.isLocked = isLocked;
    }
    if (typeof isArchived === 'boolean') {
      updates.isArchived = isArchived;
    }
    if (typeof projectName === 'string') {
      updates.projectName = projectName.trim();
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid metadata updates provided' });
    }

    const session = await ChatSession.findOneAndUpdate(
      query,
      { $set: updates },
      { new: true }
    );

    if (!session) {
      return res.status(404).json({ error: 'Session not found or access denied' });
    }

    return res.json({ success: true, session });
  } catch (err) {
    console.error(`[CHAT META ERROR] ${err.message}`);
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/:sessionId', optionalVerifyToken, identifyGuest, async (req, res) => {
  try {
    const { sessionId } = req.params;
    const userId = req.user?.id;
    const guestId = req.guest?.guestId;

    const query = { sessionId };
    if (userId) query.userId = userId;
    else if (guestId) query.guestId = guestId;
    else return res.status(401).json({ error: "Unauthorized" });

    const existing = await ChatSession.findOne(query);
    if (!existing) {
      return res.status(404).json({ error: 'Session not found or access denied' });
    }
    if (existing.isLocked) {
      return res.status(403).json({
        error: 'This chat is locked. Unlock it with your 4-digit PIN before deleting.',
      });
    }

    const session = await ChatSession.findOneAndDelete(query);
    if (session && userId) {
      await userModel.findByIdAndUpdate(userId, { $pull: { chatSessions: session._id } });
    } else if (session && guestId) {
      // Guest session deleted
      const guest = await Guest.findOne({ guestId });
      if (guest) {
        guest.sessionIds = guest.sessionIds.filter(id => id !== sessionId);
        await guest.save();
      }
    }
    res.json({ message: 'History cleared' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;

