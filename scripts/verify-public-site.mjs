import fs from 'node:fs';
import crypto from 'node:crypto';
const files=['index.html','blog/index.html','blog/apple-ios-giftcard-gpt-recharge.html','blog/chatgpt-plus-pro-price.html','blog/alipay-wechat-chatgpt-plus.html','assets/wx-widget.js','assets/wx-contact.jpg'];
function normalize(body) {
  return body.replace(/<script[^>]*src=["']https:\/\/static\.cloudflareinsights\.com\/[^>]*>\s*<\/script>/g,'').replace(/\s+/g,'').trim();
}
for (const file of files) {
  let success=false;
  for (let attempt=0;attempt<4;attempt++) {
    try {
      const route=file==='index.html'?'':file==='blog/index.html'?'blog/':file;
      const response=await fetch(`https://www.gptc.cc/${route}?release=${process.env.GITHUB_SHA||Date.now()}`,{signal:AbortSignal.timeout(20000)});
      if(!response.ok) throw new Error(`HTTP ${response.status}`);
      const actual=Buffer.from(await response.arrayBuffer()),expected=fs.readFileSync(file);
      const match=file.endsWith('.html')?normalize(actual.toString())===normalize(expected.toString()):actual.equals(expected);
      if(!match) throw new Error('content mismatch');
      console.log(`VERIFIED ${file} ${crypto.createHash('sha256').update(actual).digest('hex').slice(0,12)}`);success=true;break;
    } catch(error) {
      console.log(`Attempt ${attempt+1}: ${file}: ${error.message}`);
      if(attempt<3) await new Promise(resolve=>setTimeout(resolve,5000));
    }
  }
  if(!success) throw new Error(`Public verification failed: ${file}`);
}
