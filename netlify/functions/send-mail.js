export default async function sendMail(request) {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Méthode non autorisée.' }, {
      status: 405,
      headers: { Allow: 'POST' },
    });
  }

  const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    return Response.json({ error: 'Le corps de la requête doit être au format JSON.' }, { status: 415 });
  }

  const input = await request.json().catch(() => null);
  const to = typeof input?.to === 'string' ? input.to.trim() : '';
  if (to.length > 254 || !/^[^\s@<>,;"\\]+@[^\s@<>,;"\\]+\.[^\s@<>,;"\\]+$/u.test(to)) {
    return Response.json({ error: 'Adresse e-mail invalide.' }, { status: 400 });
  }

  const { step, replyToId } = input;
  if (step !== 1 && step !== 2) {
    return Response.json({ error: 'Étape de réservation invalide.' }, { status: 400 });
  }

  const city = typeof input.city === 'string' ? input.city.trim() : '';
  const flight = typeof input.flight === 'string' ? input.flight.trim() : '';
  if (step === 2) {
    if (!city || !flight || city.length > 100 || flight.length > 32 || /[\r\n]/.test(city + flight)) {
      return Response.json({ error: 'Ville ou numéro de vol invalide.' }, { status: 400 });
    }
    if (typeof replyToId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(replyToId)) {
      return Response.json({ error: 'La référence du premier e-mail est invalide.' }, { status: 400 });
    }
  }

  const apiKey = Netlify.env.get('RESEND_API_KEY');
  const from = Netlify.env.get('FROM_EMAIL');
  if (!apiKey || !from) {
    return Response.json({ error: 'Le service d’envoi d’e-mails est indisponible.' }, { status: 503 });
  }

  const emailsUrl = 'https://api.resend.com/emails';
  const authorization = { Authorization: `Bearer ${apiKey}` };
  const subject = 'KEM Voyages – Votre dossier de vol';
  const message = {
    from,
    to: [to],
    subject,
    text: 'Bonjour,\n\nVotre dossier de vol KEM Voyages est verrouillé. Ne l’ouvrez pas avant l’embarquement.\n\nKEM Voyages',
  };

  try {
    if (step === 2) {
      // Resend's API ID identifies the resource. The email thread uses its Message-ID header.
      const original = await fetch(`${emailsUrl}/${replyToId}`, {
        headers: authorization,
        signal: AbortSignal.timeout(8000),
      });
      if (original.status === 404) {
        return Response.json({ error: 'Le premier e-mail du dossier est introuvable.' }, { status: 400 });
      }
      if (!original.ok) throw new Error(`Resend lookup failed (${original.status})`);

      const parent = await original.json();
      const parentRecipient = Array.isArray(parent.to) && parent.to.some(
        (address) => typeof address === 'string' && address.toLowerCase() === to.toLowerCase(),
      );
      if (parent.subject !== subject || !parentRecipient) {
        return Response.json({ error: 'Le premier e-mail ne correspond pas à ce dossier.' }, { status: 400 });
      }

      const messageId = parent.message_id;
      if (typeof messageId !== 'string' || !/^<[^\s<>,@]+@[^\s<>,@]+>$/.test(messageId)) {
        return Response.json({ error: 'Le premier e-mail n’est pas encore disponible. Réessayez dans un instant.' }, { status: 503 });
      }

      message.subject = `Re: ${subject}`;
      message.text = `Bonjour,\n\nVoici les détails de votre vol KEM Voyages.\n\nDestination : ${city}\nVol : ${flight}\n\nBon voyage,\nKEM Voyages`;
      message.headers = { 'In-Reply-To': messageId, References: messageId };
    }

    const sent = await fetch(emailsUrl, {
      method: 'POST',
      headers: { ...authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(8000),
    });
    if (!sent.ok) throw new Error(`Resend send failed (${sent.status})`);

    const { id } = await sent.json();
    if (typeof id !== 'string' || !id) throw new Error('Missing Resend email ID');
    return Response.json({ id });
  } catch {
    return Response.json({ error: 'Le service d’envoi n’a pas pu traiter cet e-mail.' }, { status: 502 });
  }
}
