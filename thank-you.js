(() => {
  'use strict';
  const id = name => document.getElementById(name);
  const values = new URLSearchParams(location.search).getAll('session_id');
  const valid = /^cs_(?:live|test)_[A-Za-z0-9]{20,200}$/;
  const session = values.length===1 && valid.test(values[0]) ? values[0] : '';
  const money = cents=>new Intl.NumberFormat('en-AU',{style:'currency',currency:'AUD'}).format(cents/100);
  const endpoint = window.PLANTS_OF_PLACE_COMMERCE?.endpoint;
  let attempts=0, checking=false;
  function clearMatchingCart(requestId){
    if(!/^[0-9a-f-]{36}$/i.test(requestId||''))return;
    try{const key='plants-of-place-cart-v1',cart=JSON.parse(localStorage.getItem(key)||'null');if(cart?.checkout?.requestId===requestId)localStorage.removeItem(key)}catch(_){}
  }
  function noConfirmation(message,canRetry){
    id('headline').textContent='Thank you for visiting.';
    id('message').textContent=message;id('retry').hidden=!canRetry;
  }
  function showPaid(data){
    if(!Number.isSafeInteger(data.totalCents)||data.totalCents<=0||!['pickup','post'].includes(data.fulfilment)||!Array.isArray(data.items)||!data.items.length||data.items.some(l=>typeof l.name!=='string'||!['tubestock','14cm'].includes(l.size)||!Number.isInteger(l.quantity)||l.quantity<1))throw Error('Invalid confirmation');
    id('headline').textContent='Something good is growing.';
    id('message').textContent='Thank you for choosing plants that belong to this landscape. Your preorder is confirmed.';
    const list=id('items');list.replaceChildren();
    for(const line of data.items){const li=document.createElement('li');const name=document.createElement('i');name.textContent=line.name;li.append(name,document.createTextNode(' · '+(line.size==='14cm'?'14 cm pot':'Tubestock')+' × '+line.quantity));list.append(li)}
    id('total').textContent=money(data.totalCents);
    // Use the recorded payment breakdown, including for earlier price schedules.
    // A cached page or an older confirmation response may lack this detail.
    const gst=id('gst');
    if(gst){
      const validTax=Number.isSafeInteger(data.taxCents)&&data.taxCents>0&&data.taxCents<data.totalCents;
      gst.textContent=validTax?'Includes '+money(data.taxCents)+' GST':'';
      gst.hidden=!validTax;
    }
    id('next').textContent=data.fulfilment==='pickup'?'We’ll be in touch when your plants are ready to collect from our Auburn Village nursery at 140 Auburn Road, Hawthorn.':'We’ll be in touch about dispatch when your plants are ready. Delivery timing will be confirmed separately.';
    id('summary').hidden=false;id('retry').hidden=true;clearMatchingCart(data.requestId);
  }
  async function check(){
    if(checking)return;checking=true;id('retry').hidden=true;id('message').textContent='We’re checking the payment for your order.';
    let poll=false;
    try{
      const url=new URL(endpoint);if(url.protocol!=='https:'||url.hostname!=='etusezzqkjvbyackadag.supabase.co'||url.pathname!=='/functions/v1/plant-commerce')throw Error('Config');
      url.searchParams.set('return','1');
      const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sessionId:session}),cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(12000)});
      if(!response.ok)throw Error('Unavailable');const data=await response.json();
      if(data.status==='paid')showPaid(data);
      else if(['pending','unknown'].includes(data.status)&&++attempts<6){id('message').textContent='Your order is being confirmed. Please don’t pay again while we check.';poll=true;}
      else noConfirmation('We cannot confirm your payment here yet. Check your Stripe receipt before paying again. If you have a receipt, we’ll be in touch about your plants.',true);
    }catch(_){noConfirmation('We cannot check your payment right now. Check your Stripe receipt before paying again.',true)}
    finally{checking=false;if(poll)setTimeout(check,2000)}
  }
  id('retry').onclick=()=>{attempts=0;check()};
  if(session && endpoint)check();else noConfirmation('If you have placed an order, keep your Stripe receipt. We’ll contact you about your preorder.',false);
})();
