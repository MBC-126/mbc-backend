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

      function decodeQP(str) {
        return str.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, hex) =>
          String.fromCharCode(parseInt(hex, 16))
        );
      }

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

        if (contentType.startsWith("text/plain") && !result.textPlain) {
          result.textPlain = encoding === "quoted-printable" ? decodeQP(cleanBody) :
                             encoding === "base64" ? atob(cleanBody) : cleanBody;
        } else if (contentType.startsWith("text/html") && !result.textHtml) {
          result.textHtml = encoding === "quoted-printable" ? decodeQP(cleanBody) :
                            encoding === "base64" ? atob(cleanBody) : cleanBody;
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

      const response = await fetch("https://n8n.mabase.app/webhook/ebe5055e-5274-4fd6-9c5f-3813102b6507", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(result)
      });

      console.log("n8n status:", response.status);

    } catch (err) {
      console.error("Worker error:", err.message, err.stack);
    }
  }
};
