"""Build the standalone demo and the same program editor for Homebridge."""
import base64
import json
import hashlib
from pathlib import Path
import re

here=Path(__file__).resolve().parent
core=here.parent
target=here/'Galcon-Setup-Preview.html'
editor=core/'homebridge-ui/public/index.html'
preview=here/'Galcon-Plugin-Config.html'
weather=here/'Galcon-Rain-Check.html'
shared={'COMMON':'common.js','PLANNER':'../homebridge-ui/rain/planner.js','RAIN':'../homebridge-ui/rain/rain.js','DRAFT':'../homebridge-ui/rain/draft.js',
        'DRAFT_UI':'draft-ui.js','PAUSE_UI':'pause-ui.js','WEEKLY_UI':'weekly-ui.js'}

def bundle(base,mapping):
    text=(here/base).read_text()
    for key,file in mapping.items():
        token='__'+key+'__'
        data=(here/file).read_text()
        assert '</script' not in data.lower() and text.count(token)==1
        text=text.replace(token,data)
    # A browser-generated blob is the only download destination.
    assignment='const url=URL.createObjectURL(blob)\n  link.href=url'
    assert text.count(assignment)==1
    other=text.replace(assignment,'').replace('href="#fern"','')
    # Only two fixed weather credit links are allowed in the shared script.
    for url,label in [('https://open-meteo.com/','Open-Meteo'),
                      ('https://creativecommons.org/licenses/by/4.0/','CC BY 4.0')]:
        link=f'<a href="{url}" rel="noopener noreferrer" target="_blank" referrerpolicy="no-referrer">{label}</a>'
        assert other.count(link)==1
        other=other.replace(link,'')
    assert not re.search(r'\b(fetch|WebSocket|XMLHttpRequest|localStorage|sessionStorage|indexedDB|navigator\.bluetooth)\b|\b(src|href)\s*=',other,re.I)
    return text

def attach_weather(text):
    """Ship the separate sample document as inert bytes, never a live script."""
    placeholder='__GARDEN_RAIN_CHECK__'
    assert text.count(placeholder)==1
    return text.replace(placeholder,base64.b64encode(rain_page().encode('utf-8')).decode('ascii'))

def render():
    text=bundle('layout.html',dict(shared,ART='scene.svg',VALVE='../valve.js',
                SETUP='setup.js',APP='demo.js',WEEKLY_CSS='weekly.css',PAUSE_CSS='pause.css'))
    assert "connect-src 'none'" in text and text.count('</script>')==1
    return attach_weather(text)

def area_script():
    """Package a single-use, opaque-origin document only for UI X."""
    transport=(here/'area-provider.js').read_text()
    assert transport.count('__PROVIDER__')==1
    source=transport.replace('__PROVIDER__',(core/'tools/forecast-client.js').read_text())
    assert source.count('window.fetch')==source.count('https://api.open-meteo.com/v1/forecast')==1
    assert '</script' not in source.lower()
    digest=base64.b64encode(hashlib.sha256(source.encode()).digest()).decode('ascii')
    policy=("default-src 'none'; connect-src https://api.open-meteo.com; "
            f"script-src 'sha256-{digest}'; base-uri 'none'; form-action 'none'")
    frame=('<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">'
           f'<meta http-equiv="Content-Security-Policy" content="{policy}"><script>{source}</script>')
    helper=(here/'rain-window.js').read_text()
    script=(here/'area-ui.js').read_text()
    assert script.count('__AREA_DOCUMENT__')==1 and script.count('__RAIN_WINDOW__')==1
    script=script.replace('__RAIN_WINDOW__',helper)
    assert not re.search(r'\b(fetch|WebSocket|XMLHttpRequest|sendBeacon)\b|\b(src|href)\s*=',script,re.I)
    result=script.replace('__AREA_DOCUMENT__',json.dumps(frame).replace('<',r'\u003c'))
    assert not re.search(r'\b(localStorage|sessionStorage|indexedDB|navigator|eval)\b',result)
    return result

def project_links(full):
    """Static links only. Restricted inline clients keep the author as text."""
    author='Author · Elad Hayun (eladhay)'
    if not full:
        return f'<div id="gg-author"><span>{author}</span></div>'
    def link(url,label):
        return f'<a href="{url}" rel="noopener noreferrer" target="_blank" referrerpolicy="no-referrer">{label}</a>'
    profile=link('https://github.com/eladhay',author)
    providers=[('https://github.com/sponsors/eladhay','GitHub Sponsors'),
               ('https://paypal.me/eladhay','PayPal'),('https://ko-fi.com/eladhay','Ko-fi')]
    support=' '.join(link(url,label) for url,label in providers)
    return (f'<div id="gg-author">{profile}</div>\n'
            f'    <div id="gg-support"><span>Support development</span><div>{support}</div></div>')

def host_editor(*,full=True,installed=True):
    script=bundle('panel.js',shared)
    css='\n'.join((here/f).read_text() for f in ['weekly.css','panel.css','pause.css'])
    assert script.count('__AREA_UI__')==1
    enabled=full and installed
    script=script.replace('__AREA_UI__',area_script() if enabled else '')
    if enabled:
        css+='\n'+(here/'area.css').read_text()
    assert '</' not in css and not re.search(r'url\s*\(|@import',css,re.I)
    script=script.replace('__CSS__',json.dumps(css))
    assert '</script' not in script.lower() and 'window.homebridge' not in script
    shell=(here/'editor.html').read_text()
    assert shell.count('__GARDEN_PROJECT__')==1
    shell=shell.replace('__GARDEN_PROJECT__',project_links(full))
    # Only the installed UI X page can offer local discovery. Other hosts
    # may log requests and the offline practice page accepts samples only.
    marker=' data-schedule-editor="1"'
    assert shell.count(marker)==1
    if not enabled:
        shell=shell.replace(marker,'')
        shell=shell[:shell.index('    <details id="gg-history"')]+shell[shell.index('    <details id="gg-learn"'):]
        shell=shell[:shell.index('      <div id="gg-bluez-check"')]+'''    </section>
'''+shell[shell.index('    <label id="gg-paste"'):]
    assert shell.count('__DRAFT_PANEL__')==1
    result=shell.replace('__DRAFT_PANEL__','<script>\n'+script+'\n</script>')
    return attach_weather(result) if full else result

def hoobs_editor():
    """A self-contained fragment for HOOBS's embedded Plugin Config browser."""
    text=host_editor(full=False)
    file_ui=(here/'draft-ui.js').read_text()
    editor_js=(core/'homebridge-ui/public/editor.js').read_text()
    source='<script src="editor.js"></script>'
    assert text.count(source)==text.count(file_ui)==1 and '</script' not in editor_js.lower()
    # Sandboxed clients can store drafts via the host without local downloads.
    methods=file_ui[file_ui.index('  return Object.freeze({'):]
    text=text.replace(file_ui, 'function draftTools(current,apply){\n  const loading=false\n'+methods)
    assert all(key not in text for key in ('__GARDEN_RAIN_CHECK__','rainCheckFile','getRainCheck'))
    text=text.replace(source,'<script>\n'+editor_js+'\n</script>')
    assert not re.search(r'\b(fetch|WebSocket|XMLHttpRequest|localStorage|createObjectURL|sessionStorage|indexedDB|navigator\.bluetooth|sendBeacon)\b|\b(src|href)\s*=',text,re.I)
    # The clock watcher knows the optional input's ID. There must be no
    # picker, file handler or download path in the generated fragment.
    assert not re.search(r'\b(draftFile|saveDraft|openDraft|(?:week|cycle)PairFile|(?:save|open)(?:Week|Cycle)Pair|comparisonTools|openForecast|FileReader|download)\b|(?<!\.)\.files\b|\bfile\.text\(',text,re.I)
    assert not re.search(r'<input\b[^>]*\btype\s*=\s*["\']?file\b',text,re.I)
    assert text.count('<script>')==text.count('</script>')==3
    return text

def preview_host():
    """Use the bundled editor with the sample-only host in this tab."""
    host=(here/'preview-host.html').read_text()
    source='<script src="editor.js"></script>'
    js=(core/'homebridge-ui/public/editor.js').read_text()
    page=host_editor(installed=False)
    assert host.count('__BUNDLED_EDITOR__')==page.count(source)==1
    assert '</script' not in js.lower() and '</template' not in (page+js).lower()
    editor_inline=page.replace(source,'<script>\n'+js+'\n</script>')
    result=host.replace('__BUNDLED_EDITOR__',editor_inline)
    assert "connect-src 'none'" in result
    assert not re.search(r'\b(fetch|WebSocket|XMLHttpRequest|localStorage|sessionStorage|indexedDB|navigator\.bluetooth)\b|\bsrc\s*=',result,re.I)
    return result

def rain_page(initial=None):
    """Standalone opt-in tool. This download always starts with local data."""
    if initial is None:
        initial={'label':'Sample plan','draft':dict(version=1,mode='weekly',zone='UTC',minutes=10,
          plan=dict(days=[0,1,2,3,4,5,6],starts=['07:30',None,None,None]),
          rain=dict(enabled=False,chance=60,minimum=2))}
    script=''
    for var,path in [('Plan','../homebridge-ui/rain/planner.js'),('Draft','../homebridge-ui/rain/draft.js'),('Rain','../homebridge-ui/rain/rain.js'),
                     ('Provider','../tools/forecast-client.js'),('factory','rain-window.js')]:
        body=(here/path).read_text()
        script+='const '+var+'=(()=>{const module={exports:{}}\n'+body+'\nreturn module.exports})()\n'
    script+=(here/'pause-ui.js').read_text()+'\n'
    script+=(here/'rain-page.js').read_text()+'\n'
    script+='rainPage('+json.dumps(initial).replace('<','\\u003c')+',Plan,Draft,Rain,Provider,factory(Plan,Draft,Rain,Provider))'
    css=(here/'rain-check.css').read_text()+'\n'+(here/'pause.css').read_text()
    assert '</script' not in script.lower() and '</' not in css
    assert not re.search(r'url\s*\(|@import',css,re.I)
    assert not re.search(r'WebSocket|XMLHttpRequest|localStorage|sessionStorage|indexedDB|navigator\.',script)
    page=(here/'rain-check.html').read_text().replace('__RAIN_STYLE__',css).replace('__RAIN_SOURCE__',script)
    assert 'connect-src https://api.open-meteo.com;' in page and page.count('</script>')==1
    assert page.count('window.fetch')==1 and 'window.homebridge' not in page
    return page

if __name__=='__main__':
    for path,result in [(target,render()),(editor,host_editor()),(preview,preview_host()),(weather,rain_page())]:
        path.write_text(result)
        print(path.name,path.stat().st_size,'bytes')
