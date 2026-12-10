"""Rebuild ../mods.js from poe2db.tw item-class pages.
Usage: python tools/build_data.py
"""
import json,re,html,os,sys,time,urllib.request,urllib.parse
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE=os.path.join(ROOT,'tools','cache')
# section -> trade stat type to match: E explicit, D desecrated, C enchant, R augment
MATCH={'normal':'E','essence':'E','perfect_essence':'E','breach_caster':'E','breach_minion':'E','breach_otherworldly':'E',
 'berserking':'E','marksman':'E','destruction':'E','soul':'E','decay':'E','chronomancy':'E','liquid':'E',
 'desecrated':'D','corrupted':'C','corruption_upgrade':'C','socketable':'R','bonded':'R'}
# group: 0 base prefix, 1 base suffix, 2 other prefix, 3 other suffix, 4 other
def group(sec,e):
    g=str(e.get('ModGenerationTypeID'))
    if g not in ('1','2'): return 4
    return (0 if sec=='normal' else 2)+(0 if g=='1' else 1)
NUM=r'-?\d+(?:\.\d+)?'
def parse_val(v):
    v=html.unescape(re.sub(r'<[^>]+>','',v))
    m=re.search(r'\(\s*('+NUM+r')\s*—\s*('+NUM+r')\s*\)',v)
    if m: return [float(m.group(1)),float(m.group(2))]
    m=re.search(NUM,v)
    return [float(m.group(0))]*2 if m else None
def strip(h): return html.unescape(re.sub(r'<[^>]+>','',h))
def lines_v(s):
    """-> [(template, [[lo,hi],...])] one per stat line"""
    raw=[]
    s=re.sub(r'<span class="secondary">.*?</span>','',str(s),flags=re.S)
    for h in re.split(r'<br\s*/?>',s):
        t=strip(h).strip()
        if not t: continue
        if raw and (t[0].islower() or re.search(r'\b(to|an|a|of|the|and|for|with|or)$',strip(raw[-1]).strip())): raw[-1]+=' '+h
        else: raw.append(h)
    out=[]
    for h in raw:
        vals=[]
        def rep(m):
            v=parse_val(m.group(1))
            if v: vals.append(v)
            return m.group(1)
        # mod-value spans contain a nested ndash span: match up to the closing of the outer span
        h2=re.sub(r"<span class='mod-value'>((?:[^<]|<span[^>]*>[^<]*</span>)*)</span>",rep,h)
        l=strip(h2)
        l=re.sub(r'\(\s*-?[\d.]+\s*—\s*-?[\d.]+\s*\)','#',l)
        l=re.sub(r'(?<![\w#])-?\d+(\.\d+)?','#',l)
        l=re.sub(r'\s+',' ',l).strip()
        if l: out.append((l,vals))
    return out
def lines(s): return [l for l,_ in lines_v(s)]
TIER_SECS={'normal':'E','desecrated':'D'}
CAT={'weapon.claw':['Claws'],'weapon.dagger':['Daggers'],'weapon.onesword':['One_Hand_Swords'],'weapon.oneaxe':['One_Hand_Axes'],
'weapon.onemace':['One_Hand_Maces'],'weapon.spear':['Spears'],'weapon.flail':['Flails'],'weapon.twosword':['Two_Hand_Swords'],
'weapon.twoaxe':['Two_Hand_Axes'],'weapon.twomace':['Two_Hand_Maces'],'weapon.warstaff':['Quarterstaves'],'weapon.talisman':['Talismans'],
'weapon.bow':['Bows'],'weapon.crossbow':['Crossbows'],'weapon.wand':['Wands'],'weapon.sceptre':['Sceptres'],'weapon.staff':['Staves'],
'armour.helmet':'Helmets_','armour.chest':'Body_Armours_','armour.gloves':'Gloves_','armour.boots':'Boots_','armour.quiver':['Quivers'],
'armour.shield':'Shields_','armour.focus':['Foci'],'armour.buckler':['Bucklers'],
'accessory.amulet':['Amulets'],'accessory.belt':['Belts'],'accessory.ring':['Rings'],
'jewel':['Ruby','Emerald','Sapphire','Diamond','Time-Lost_Ruby','Time-Lost_Emerald','Time-Lost_Sapphire','Time-Lost_Diamond'],
'flask.life':['Life_Flasks'],'flask.mana':['Mana_Flasks'],'flask.charm':['Charms'],
'map.waystone':'Waystones_','map.tablet':'_Tablet','sanctum.relic':'_Relic'}
def fetch(url):
    req=urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0'})
    return urllib.request.urlopen(req,timeout=120).read().decode('utf8')
os.makedirs(CACHE,exist_ok=True)
def cached(name,url,parse=json.loads):
    fn=os.path.join(CACHE,name)
    if not (os.path.exists(fn) and time.time()-os.path.getmtime(fn)<86400):
        open(fn,'w',encoding='utf8').write(fetch(url)); time.sleep(0.3)
    return parse(open(fn,encoding='utf8').read())
index=cached('Modifiers.html','https://poe2db.tw/us/Modifiers',lambda x:x)
allpages=sorted(set(re.sub(r'^/us/','',m) for m in re.findall(r'href="([^"#]+)#ModifiersCalc"',index)))
allpages+=['Waystones_low_tier','Waystones_mid_tier','Waystones_top_tier']
def page_parse(h):
    i=h.index('new ModsView(')+13
    d,_=json.JSONDecoder().raw_decode(h[i:])
    code=((d.get('opt') or {}).get('ItemClassesCode') or '').replace(' ','')
    # base items listed on the page (only links of the page's own item class)
    d['_bases']=sorted(set(html.unescape(n) for c,n in re.findall(r'<a class="whiteitem ([^"]*)"[^>]*>([^<]+)</a>',h) if c.split()[0]==code))
    return d
def load(p): return cached(p+'.html','https://poe2db.tw/us/'+p,page_parse)
# game data (repoe-fork export of the game files): base tags + mod spawn weights, used for per-base exclusions
RMODS=cached('repoe_mods.json','https://repoe-fork.github.io/poe2/mods.json')
RBASES=cached('repoe_base_items.json','https://repoe-fork.github.io/poe2/base_items.json')
def pages(spec):
    if isinstance(spec,list): return spec
    return sorted(p for p in allpages if (p.startswith(spec) if spec.endswith('_') else p.endswith(spec)))
def modid(e):
    m=re.search(r'Mods/([^&]+)',urllib.parse.unquote(e.get('hover') or '')); return m.group(1) if m else None
def local_flag(e):
    i=modid(e)
    if not i or i not in RMODS: return 2
    return 1 if any(st['id'].startswith('local_') for st in RMODS[i]['stats']) else 0
def weight(mid,tags):
    for sw in RMODS[mid]['spawn_weights']:
        if sw['tag'] in tags: return sw['weight']
    return 0

# ---- tables ----
L=[]; Li={}
def li(l):
    if l not in Li: Li[l]=len(L); L.append(l)
    return Li[l]
F=[]; Fi={}
P=[]; Pi={}
MC='EDCR'
def build_pool(page_list, keep):
    """keep(page, sec, entry) -> bool. Returns pool index."""
    seen=set(); rows=[]; fams={}
    for p in page_list:
        pfams={}
        d=load(p)
        for sec,m in MATCH.items():
            for e in d.get(sec) or []:
                if not isinstance(e,dict) or 'str' not in e or not keep(p,sec,e): continue
                g=group(sec,e); lv=lines_v(e['str']); lf=local_flag(e)
                for l,_ in lv:
                    if (l,g,m,lf) in seen: continue
                    seen.add((l,g,m,lf)); rows.append((g,len(rows),l,m,lf))
                if sec in TIER_SECS and g in (0,1,2,3) and lv:
                    key=(TIER_SECS[sec],g,tuple(l for l,_ in lv),tuple(e.get('ModFamilyList') or []),lf)
                    t=(int(float(e.get('Level') or 0)),tuple(tuple(tuple(x) for x in v) for _,v in lv))
                    pfams.setdefault(key,set()).add(t)
        # families are kept per page; identical ones from several pages collapse below
        for key,ts in pfams.items(): fams.setdefault((key,frozenset(ts)),(key,ts,p))
    rows.sort()
    flat=[]
    for g,_,l,m,lf in rows: flat+= [li(l),g,MC.index(m)+4*lf]
    fl=[]
    keycount={}
    for (key,_),(k2,ts,p) in fams.items(): keycount[key]=keycount.get(key,0)+1
    for (key,_),(k2,ts,p) in fams.items():
        m,g,ls,_,lf=key
        # same mod family with different tier lists on different pages (e.g. relic sizes): label with the page
        src=p.replace('_',' ') if keycount[key]>1 else ''
        ts=sorted(ts,key=lambda t:(-t[0],[-abs(x) for v in t[1] for r in v for x in r]))
        fam=json.dumps([m,g,[li(x) for x in ls],[[lvl,[[list(r) for r in v] for v in vals]] for lvl,vals in ts],lf,src])
        if fam not in Fi: Fi[fam]=len(F); F.append(json.loads(fam))
        fl.append(Fi[fam])
    key=json.dumps([flat,sorted(fl)])
    if key not in Pi: Pi[key]=len(P); P.append([flat,sorted(fl)])
    return Pi[key]

C={}; used=set()
for cat,spec in CAT.items():
    ps=pages(spec); used.update(ps)
    C[cat]=build_pool(ps, lambda p,sec,e: True)
    print('cat',cat,len(ps))
print('unused pages:',sorted(set(allpages)-used))

# ---- bases ----
page_of_cat={p:cat for cat,spec in CAT.items() for p in pages(spec)}
listed={}
for p in page_of_cat:
    for b in load(p)['_bases']: listed.setdefault(b,[]).append(p)
rb={}
for k,v in RBASES.items():
    if v.get('name'): rb.setdefault(v['name'],[]).append(v)
def rtags(name):
    vs=rb.get(name) or []
    vs=[v for v in vs if v.get('release_state')=='released'] or vs
    return set(vs[0]['tags']) if vs else None
def page_tags(p): return set(((load(p).get('opt') or {}).get('tags') or '').split(',')) - {''}
B={}; base_cat={}; report={'multi':[],'nolist':[],'excluded':{},'page_disagree':{}}
def base_pool(name, plist):
    tags=rtags(name)
    if len(plist)>1 and tags:
        m=[p for p in plist if page_tags(p) and page_tags(p)<=tags]
        if len(m)==1: report['multi'].append((name,plist,m[0])); plist=m
    if len(plist)!=1: return None
    p=plist[0]; base_cat[name]=page_of_cat[p]
    others=[b for b in load(p)['_bases'] if b!=name]
    def keep(pp,sec,e):
        if sec!='normal' or not tags: return True
        i=modid(e)
        if not i or i not in RMODS or weight(i,tags)>0: return True
        # game data says this base can't roll it: drop only if another base on the same page can (base-specific rule);
        # if no base on the page can, poe2db and game data disagree about the whole page -> keep poe2db
        for o in others:
            ot=rtags(o)
            if ot and weight(i,ot)>0:
                report['excluded'].setdefault(name,[]).append(i); return False
        report['page_disagree'].setdefault(p,set()).add(i)
        return True
    return build_pool([p],keep)
for name,plist in sorted(listed.items()):
    pi=base_pool(name,plist)
    if pi is not None: B[name]=pi
# bases with their own page (jewels, tablets, relics): page base name == base name
for p in page_of_cat:
    bn=(load(p).get('opt') or {}).get('BaseItemName')
    if bn and bn not in B: B[bn]=build_pool([p],lambda pp,sec,e: True); base_cat[bn]=page_of_cat[p]
# waystones: union of the three tier pages, filtered by the waystone's spawn tags
wp=pages('Waystones_')
for name,vs in rb.items():
    if not name.startswith('Waystone (Tier'): continue
    tags=rtags(name)
    if 'map_key_highest' in tags: tags=tags|{'map_key_high'}
    def keep(pp,sec,e,tags=tags):
        if sec!='normal': return pp==('Waystones_low_tier' if 'map_key_low' in tags else 'Waystones_mid_tier' if 'map_key_medium' in tags else 'Waystones_top_tier')
        # first matching tag decides, so an explicit map_key_highest:0 still wins over the added map_key_high
        i=modid(e); return not i or i not in RMODS or weight(i,tags)>0
    B[name]=build_pool(wp,keep); base_cat[name]='map.waystone'
# bases not listed on any poe2db page (e.g. unique-only bases): same item class + attribute tags as a page
code_pages={}
for p in page_of_cat: code_pages.setdefault(((load(p).get('opt') or {}).get('ItemClassesCode') or '').replace(' ',''),[]).append(p)
for name,vs in rb.items():
    if name in B: continue
    v=([x for x in vs if x.get('release_state')=='released'] or vs)[0]
    cps=code_pages.get(v.get('item_class','').replace(' ',''))
    if not cps: continue
    tags=set(v['tags'])
    m=[p for p in cps if page_tags(p) and page_tags(p)<=tags] if len(cps)>1 else cps
    if len(m)==1:
        B[name]=build_pool(m,lambda pp,sec,e: True); base_cat[name]=page_of_cat[m[0]]; report['nolist'].append((name,m[0]))
print('bases',len(B),'pools',len(P),'families',len(F),'lines',len(L))
print('bases on several pages, resolved by tags:',report['multi'])
print('bases with base-specific exclusions:',{k:len(v) for k,v in report['excluded'].items()})
print('page-wide disagreements kept from poe2db:',{k:sorted(v) for k,v in report['page_disagree'].items()})
print('unlisted bases mapped by tags:',len(report['nolist']))
def req_level(name):
    vs=rb.get(name) or []
    v=([x for x in vs if x.get('release_state')=='released'] or vs or [{}])[0]
    return (v.get('requirements') or {}).get('level') or v.get('drop_level') or 0
# G: gem name -> kinds (a skill, s support, m meta), for the item-search group of the gem categories
GK={'Active Skill Gem':'a','Support Skill Gem':'s','Meta Skill Gem':'m'}
G={}
for v in RBASES.values():
    k=GK.get(v.get('item_class'))
    if k and v.get('name') and v.get('release_state')=='released': G[v['name']]=''.join(sorted(set(G.get(v['name'],'')+k)))
# R: required level (drop level when the base has none), for sorting the item-search group
out=dict(L=L,F=F,P=P,C=C,B={k:[v,base_cat[k]] for k,v in sorted(B.items())},R={k:req_level(k) for k in sorted(B)},G=dict(sorted(G.items())))
js='window.__PMF='+json.dumps(out,separators=(',',':'),ensure_ascii=False).replace('.0,',',').replace('.0]',']')+';'
open(os.path.join(ROOT,'mods.js'),'w',encoding='utf8').write(js); print('bytes',len(js))
