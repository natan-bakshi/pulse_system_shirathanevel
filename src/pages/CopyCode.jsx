import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

const text = {
  he: {
    brand: 'שירת הנבל', title: 'קוד האימות שלכם', copy: 'העתקת הקוד', copied: 'הקוד הועתק',
    next: 'חזרו לטופס האירוע והדביקו את הקוד.', failed: 'לא הצלחנו להעתיק. אפשר ללחוץ לחיצה ארוכה על הקוד ולהעתיק.',
    missing: 'לא נמצא קוד בקישור. הקוד מופיע בהודעת הוואטסאפ ששלחנו לכם.'
  },
  en: {
    brand: 'Shirat HaNevel', title: 'Your verification code', copy: 'Copy code', copied: 'Code copied',
    next: 'Go back to the event form and paste the code.', failed: 'We could not copy it. Press and hold the code to copy it.',
    missing: 'No code was found in this link. The code is in the WhatsApp message we sent you.'
  }
};

// Target of the WhatsApp "copy code" button. The code arrives only in the URL
// fragment and is never stored, logged or sent anywhere.
export default function CopyCode() {
  const language = new URLSearchParams(window.location.search).get('lang') === 'en' ? 'en' : 'he';
  const t = text[language];
  const [code] = useState(() => /^#([0-9]{6})$/.exec(window.location.hash)?.[1] || '');
  const [state, setState] = useState('');
  const codeRef = useRef(null);

  useEffect(() => {
    document.title = t.title;
    // Keep the one-time code out of the browser history.
    if (window.location.hash) window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, [t.title]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setState('copied');
    } catch {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(codeRef.current);
      selection.removeAllRanges();
      selection.addRange(range);
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { /* the code stays selected for manual copy */ }
      setState(ok ? 'copied' : 'failed');
    }
  };

  return (
    <main lang={language} dir={language === 'en' ? 'ltr' : 'rtl'} className="min-h-screen bg-gradient-to-b from-stone-100 via-amber-50/30 to-white px-3 py-6 sm:py-10 text-stone-800">
      <article className="mx-auto max-w-md rounded-3xl border border-stone-200 bg-white p-6 sm:p-10 text-center shadow-lg space-y-6">
        <p className="text-red-900 font-semibold tracking-wide">{t.brand}</p>
        <h1 className="text-2xl font-bold text-red-950">{t.title}</h1>
        {code ? <>
          <p ref={codeRef} dir="ltr" className="select-all text-4xl font-bold tracking-widest">{code}</p>
          <Button className="w-full h-12 text-base bg-red-900" onClick={copy}>{state === 'copied' ? t.copied : t.copy}</Button>
          <p role="status" className="min-h-6 text-sm text-stone-600">{state === 'copied' ? t.next : state === 'failed' ? t.failed : ''}</p>
        </> : <p>{t.missing}</p>}
      </article>
    </main>
  );
}
