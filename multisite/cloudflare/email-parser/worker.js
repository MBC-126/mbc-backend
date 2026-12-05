export default {
  async email(message, env, ctx) {
    try {
      // Whitelist expéditeurs autorisés
      const ALLOWED_SENDERS = [
        "chap.phone@gmail.com",
        "kevin.chapoulie@intradef.gouv.fr",
        "christophe.menoury@intradef.gouv.fr",
        "antonin.garlenc@intradef.gouv.fr",
      ];

      if (!ALLOWED_SENDERS.includes(message.from.toLowerCase())) {
        console.log("Sender not allowed:", message.from);
        return;
      }

      // L'adresse seule peut être usurpée (DMARC « p=none » chez intradef et gmail) : on exige que Cloudflare
      // ait validé DMARC pour le domaine de l'expéditeur, et que l'adresse affichée soit celle de l'enveloppe.
      const sender = message.from.toLowerCase();
      const domain = sender.split("@")[1];
      const results = (message.headers.get("authentication-results") || "").split(/,\s*(?=[\w.-]+;)/)[0];
      const shown = ((message.headers.get("from") || "").match(/[^\s<>"]+@[^\s<>"]+/) || [""])[0].toLowerCase();
      const escaped = domain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const dmarc = new RegExp("(^|;)\\s*dmarc=pass\\s+header\\.from=" + escaped + "(\\s|;|$)", "i");
      if (!results.startsWith("mx.cloudflare.net;") || !dmarc.test(results) || shown !== sender) {
        console.log("Sender not authenticated:", sender, "| from:", shown, "| dmarc pass:", dmarc.test(results));
        return;
      }

      const rawEmail = await new Response(message.raw).text();
      
      const result = {
        from: message.from,
        to: message.to,
        subject: message.headers.get("subject") || "",
        textPlain: "",
        textHtml: "",
        images: [],
        pdfs: []
      };

      // Décodage selon le jeu de caractères annoncé (UTF-8 par défaut) : sans lui, « é » devenait « Ã© ».
      function decodeBytes(bytes, charset) {
        try { return new TextDecoder(charset || "utf-8").decode(bytes); }
        catch { return new TextDecoder("utf-8").decode(bytes); }
      }
      function qpBytes(str) {
        const s = str.replace(/=\r?\n/g, "");
        const out = [];
        for (let i = 0; i < s.length; i++) {
          if (s[i] === "=" && /^[0-9A-F]{2}$/i.test(s.substr(i + 1, 2))) { out.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
          else out.push(...new TextEncoder().encode(s[i]));
        }
        return new Uint8Array(out);
      }
      const b64Bytes = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));
      function decodeText(body, encoding, charset) {
        if (encoding === "quoted-printable") return decodeBytes(qpBytes(body), charset);
        if (encoding === "base64") return decodeBytes(b64Bytes(body), charset);
        return body;
      }
      // Objet encodé (=?UTF-8?Q?...?= ou =?UTF-8?B?...?=).
      function decodeWords(value) {
        return value.replace(/=\?([^?]+)\?([QqBb])\?([^?]*)\?=(\s+(?==\?))?/g, (_, charset, mode, text) =>
          mode.toUpperCase() === "B" ? decodeBytes(b64Bytes(text), charset) : decodeBytes(qpBytes(text.replace(/_/g, " ")), charset));
      }
      result.subject = decodeWords(result.subject);

      const boundaryRegex = /boundary="?([^"\r\n;]+)"?/gi;
      const boundaries = [];
      let bMatch;
      while ((bMatch = boundaryRegex.exec(rawEmail)) !== null) {
        const b = bMatch[1].trim();
        if (!boundaries.includes(b)) boundaries.push(b);
      }

      let parts = [rawEmail];
      for (const boundary of boundaries) {
        const newParts = [];
        for (const part of parts) {
          const split = part.split(`--${boundary}`);
          if (split.length > 1) {
            newParts.push(...split);
          } else {
            newParts.push(part);
          }
        }
        parts = newParts;
      }

      for (const part of parts) {
        const headerEnd = part.indexOf("\r\n\r\n");
        if (headerEnd === -1) continue;

        const headers = part.substring(0, headerEnd);
        const body = part.substring(headerEnd + 4);

        const contentType = headers.match(/Content-Type:\s*([^\r\n;]+)/i)?.[1]?.trim().toLowerCase();
        const encoding = headers.match(/Content-Transfer-Encoding:\s*([^\r\n]+)/i)?.[1]?.trim().toLowerCase();

        if (!contentType) continue;

        const cleanBody = encoding === "base64"
          ? body.replace(/\r\n|\n/g, "").trim()
          : body.trim();

        const charset = headers.match(/charset="?([^";\r\n]+)"?/i)?.[1]?.trim();

        if (contentType.startsWith("text/plain") && !result.textPlain) {
          result.textPlain = decodeText(cleanBody, encoding, charset);
        } else if (contentType.startsWith("text/html") && !result.textHtml) {
          result.textHtml = decodeText(cleanBody, encoding, charset);
        } else if (contentType.startsWith("image/") && cleanBody.length > 100) {
          result.images.push({ mimeType: contentType, data: cleanBody });
        } else if (contentType === "application/pdf" && cleanBody.length > 100) {
          result.pdfs.push({ mimeType: "application/pdf", data: cleanBody });
        }
      }

      console.log("subject:", result.subject);
      console.log("textPlain length:", result.textPlain.length);
      console.log("images:", result.images.length);
      console.log("pdfs:", result.pdfs.length);

      const payload = JSON.stringify(result);

      // Ma Base Connectée V2 (préprod) : copie du même mail vers le flux avec validation humaine.
      // Indépendante du flux historique : si elle échoue, rien ne change pour lui.
      ctx.waitUntil(
        fetch("https://n8n.mabase.app/webhook/mbc-v2-mail-7f3c2a91-5d4e-4b8a-9c61-2e0f8d47b3a5", {
          method: "POST",
          // Clé partagée avec n8n : sans elle, le flux V2 refuse l'envoi (personne ne peut se faire passer pour le worker).
          headers: { "Content-Type": "application/json", "X-MBC-Worker": env.MBC_V2_KEY || "" },
          // V2 seulement : les contrôles posés par Cloudflare, pour vérifier l'expéditeur côté serveur.
          body: JSON.stringify({ ...result, auth: {
            envelopeFrom: message.from,
            headerFrom: message.headers.get("from"),
            authenticationResults: message.headers.get("authentication-results"),
            arc: message.headers.get("arc-authentication-results"),
            receivedSpf: message.headers.get("received-spf"),
            dkimSignature: (message.headers.get("dkim-signature") || "").slice(0, 300)
          } })
        })
          .then(r => console.log("n8n V2 status:", r.status))
          .catch(e => console.error("n8n V2 error:", e.message))
      );

      // Recette V2 : un objet commençant par « [V2] », ou une réponse à une proposition V2 ([MBC-…]), ne va pas au flux historique.
      if (/^\s*\[V2\]/i.test(result.subject) || /\[MBC-[0-9A-F]{16}\]/i.test(result.subject)) {
        console.log("Recette V2 : flux historique non appelé.");
        return;
      }

      const response = await fetch("https://n8n.mabase.app/webhook/ebe5055e-5274-4fd6-9c5f-3813102b6507", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload
      });

      console.log("n8n status:", response.status);

    } catch (err) {
      console.error("Worker error:", err.message, err.stack);
    }
  }
};
