const originalLink = document.getElementById('original-link');
const originalDate = document.getElementById('original-date');

function mimeDecode(mimeText) {
    return decodeURIComponent(mimeText
        .replace(/\r?\n /g, '')
        .replace(/=\?utf-8\?Q\?(.*?)\?=/g, function (_, mimeWord) {
            return mimeWord.replace(/=/g, '%');
        }));
}

async function loadMhtInfo() {
    try {
        const tabs = await chrome.tabs.query({ currentWindow: true, active: true });
        const tab = tabs && tabs[0];
        if (!tab || !tab.url) throw new Error('No active MHT tab');

        const res = await fetch(tab.url, { headers: { Range: 'bytes=0-16384' } });
        if (!res) throw new Error('Could not read the saved MHT file');
        const mhtText = await res.text();
        const getMimeHeader = function (headerName) {
            return mhtText.match(new RegExp('^' + headerName + ': (.*?)\\r?\\n[^ ]', 'ms'))?.[1];
        };

        const contentLocation = getMimeHeader('Content-Location');
        const subject = getMimeHeader('Subject');
        const date = getMimeHeader('Date');
        if (!contentLocation || !subject || !date) throw new Error('MHT headers are missing or incomplete');

        originalLink.title = originalLink.href = contentLocation;
        originalLink.textContent = mimeDecode(subject);
        originalDate.textContent = new Date(date).toLocaleString();
    } catch (error) {
        originalLink.removeAttribute('href');
        originalLink.textContent = 'Saved file info unavailable';
        originalLink.title = 'Could not read the MHT file. Check file URL access in the extension settings.';
        originalDate.textContent = 'Enable “Allow access to file URLs” and reload the saved file.';
        console.error('SaveAsMHT: could not read MHT file info', error);
    }
}

loadMhtInfo();
