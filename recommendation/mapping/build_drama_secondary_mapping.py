"""Validate unmatched dramas with TMDB details and alternative titles.

The primary content_mapping.csv and all processed inputs are read-only.
"""
from __future__ import annotations

import csv, hashlib, json, os, re, socket, subprocess, tempfile, threading, time, unicodedata
import urllib.error, urllib.parse, urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ANALYSIS = ROOT / "recommendation/mapping/drama_unmatched_analysis.csv"
PRIMARY = ROOT / "recommendation/mapping/content_mapping.csv"
OUTPUT = ROOT / "recommendation/mapping/drama_secondary_mapping.csv"
MANUAL = ROOT / "recommendation/mapping/drama_manual_review.csv"
REPORT = ROOT / "recommendation/reports/drama_secondary_mapping_report.md"
ENV = ROOT / ".env"
API = "https://api.themoviedb.org/3"
WORKERS = 5
WS = re.compile(r"\s+")
SEASON = re.compile(r"\b(?:season|series|part|시즌|파트)\s*(?:\d+|[ivxlcdm]+)\b", re.I)
FIELDS = ["kdrama_id","kaggle_title","normalized_title","kaggle_year","previous_status","previous_reason","tmdb_id","tmdb_name","tmdb_original_name","tmdb_year","tmdb_original_language","tmdb_origin_country","matched_alternative_title","alternative_title_country","title_similarity","year_diff","candidate_count","match_method","suggested_status","match_confidence","match_reason","review_required"]
MANUAL_FIELDS = ["kdrama_id","kaggle_title","kaggle_year","tmdb_id","tmdb_name","tmdb_original_name","tmdb_year","matched_alternative_title","alternative_title_country","year_diff","suggested_status","match_reason"]
STATS = Counter(); LOCK = threading.Lock()

def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def norm(value):
    text=unicodedata.normalize("NFKC",value or "").casefold()
    text="".join(" " if unicodedata.category(ch)[0] in {"P","S"} else ch for ch in text)
    return WS.sub(" ",text).strip()
def year(value):
    m=re.search(r"(?:18|19|20|21)\d{2}",str(value or ""));return int(m.group()) if m else None
def load_key():
    for raw in ENV.read_text(encoding="utf-8").splitlines():
        if raw.strip().startswith("TMDB_API_KEY="):
            value=raw.split("=",1)[1].strip().strip("\"'")
            if value:return value
    raise RuntimeError("TMDB_API_KEY missing")
def force_ipv4():
    original=socket.getaddrinfo
    socket.getaddrinfo=lambda host,port,family=0,type=0,proto=0,flags=0: original(host,port,socket.AF_INET,type,proto,flags)
def record(status):
    with LOCK:
        STATS["total"]+=1;STATS[str(status)]+=1
        if 200<=status<300:STATS["success"]+=1
        elif status not in (401,404,429):STATS["other_error"]+=1
def call(path,key,query=None):
    bearer=key.startswith("eyJ") or key.count(".")==2
    params=dict(query or {})
    if not bearer:params["api_key"]=key
    url=f"{API}{path}?{urllib.parse.urlencode(params)}"
    for attempt in range(5):
        try:
            args=["curl.exe","-4","-sS","--max-time","20","-w","\n%{http_code}","-H","Accept: application/json","-H","User-Agent: LITCUT-Drama-Secondary/1.0"]
            if bearer:args.extend(["-H",f"Authorization: Bearer {key}"])
            args.append(url)
            completed=subprocess.run(args,capture_output=True,check=False)
            raw=completed.stdout.decode("utf-8",errors="replace")
            body,separator,status_text=raw.rpartition("\n")
            status=int(status_text) if separator and status_text.isdigit() else 0
            record(status)
            if status==200:return json.loads(body),""
            if status==429 or status>=500:time.sleep(1.5*(attempt+1));continue
            return {},f"HTTP {status or 'transport'}"
        except Exception as exc:
            with LOCK:STATS["total"]+=1;STATS["other_error"]+=1
            if attempt<4:time.sleep(attempt+1);continue
            return {},type(exc).__name__
    return {},"request_failed"
def fetch(tmdb_id,key):
    detail,error=call(f"/tv/{tmdb_id}",key,{"language":"ko-KR","append_to_response":"alternative_titles"})
    alternatives=(detail.get("alternative_titles") or {}).get("results",[])
    return tmdb_id,detail,alternatives,error
def atomic_csv(path,fields,rows):
    path.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(prefix=path.stem+"_",suffix=".tmp",dir=path.parent);os.close(fd)
    try:
        with open(tmp,"w",encoding="utf-8-sig",newline="") as handle:
            writer=csv.DictWriter(handle,fieldnames=fields,extrasaction="ignore");writer.writeheader();writer.writerows(rows)
        os.replace(tmp,path)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
def atomic_text(path,text):
    fd,tmp=tempfile.mkstemp(prefix=path.stem+"_",suffix=".tmp",dir=path.parent);os.close(fd)
    try:Path(tmp).write_text(text,encoding="utf-8");os.replace(tmp,path)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
def classify(source,data,id_usage):
    detail,alts,error=data
    out={field:"" for field in FIELDS}
    out.update(kdrama_id=source["kdrama_id"],kaggle_title=source["kaggle_title"],normalized_title=source["normalized_title"],kaggle_year=source["kaggle_year"],previous_status=source["suggested_status"],previous_reason=source["analysis_reason"],tmdb_id=source["tmdb_candidate_id"],candidate_count=source["candidate_count"],title_similarity=source["title_similarity"])
    if error or not detail:
        out.update(match_method="tmdb_validation_error",suggested_status="REVIEW_REQUIRED",match_confidence="0.0",match_reason=f"TMDB validation failed: {error}",review_required="true");return out
    name=detail.get("name") or "";original=detail.get("original_name") or "";tyear=year(detail.get("first_air_date"));kyear=year(source["kaggle_year"]);yd=abs(tyear-kyear) if tyear and kyear else None
    matches=[alt for alt in alts if norm(alt.get("title") or "")==norm(source["kaggle_title"])]
    alt=matches[0] if len(matches)==1 else None
    out.update(tmdb_name=name,tmdb_original_name=original,tmdb_year=tyear or "",tmdb_original_language=detail.get("original_language") or "",tmdb_origin_country="|".join(detail.get("origin_country") or []),matched_alternative_title=(alt or {}).get("title", ""),alternative_title_country=(alt or {}).get("iso_3166_1", ""),year_diff=yd if yd is not None else "")
    collision=id_usage[source["tmdb_candidate_id"]]>1
    season=bool(SEASON.search(source["kaggle_title"]))
    prior_high=source["suggested_status"]=="HIGH"
    direct=norm(source["kaggle_title"]) in {norm(name),norm(original)}
    if collision or len(matches)>1:
        out.update(match_method="candidate_collision",suggested_status="AMBIGUOUS",match_confidence="0.0",match_reason="TMDB candidate is shared or multiple exact alternative titles exist",review_required="true")
    elif prior_high and direct and yd is not None and yd<=1 and not season:
        out.update(match_method="high_detail_revalidated",suggested_status="HIGH_CONFIRMED",match_confidence="1.0" if yd==0 else "0.95",match_reason="name/original_name and TV year revalidated against TMDB detail",review_required="false")
    elif prior_high:
        out.update(match_method="high_revalidation_failed",suggested_status="REVIEW_REQUIRED",match_confidence="0.6",match_reason="previous HIGH did not satisfy all detail revalidation conditions",review_required="true")
    elif alt and yd is not None and yd<=1 and not season:
        out.update(match_method="alternative_title_exact_year",suggested_status="ALT_TITLE_HIGH",match_confidence="1.0" if yd==0 else "0.95",match_reason=f"exact alternative title ({out['alternative_title_country'] or 'country unknown'}) + TV + year within 1",review_required="false")
    elif alt and yd is not None and yd==2 and not season:
        out.update(match_method="alternative_title_exact_year_2",suggested_status="MEDIUM",match_confidence="0.85",match_reason="exact alternative title + TV + year difference 2",review_required="true")
    elif alt:
        out.update(match_method="alternative_title_exact_needs_review",suggested_status="REVIEW_REQUIRED",match_confidence="0.7",match_reason="alternative title exact but year/season evidence is not safe",review_required="true")
    else:
        score=float(source["title_similarity"] or 0)
        status="REVIEW_REQUIRED" if score>=95 or (yd is not None and yd<=1) else "UNMATCHED"
        out.update(match_method="no_alternative_title_match",suggested_status=status,match_confidence="0.5" if status=="REVIEW_REQUIRED" else "0.0",match_reason="candidate detail found but no exact alternative title match",review_required="true" if status=="REVIEW_REQUIRED" else "false")
    return out
def main():
    force_ipv4();key=load_key();before=sha(PRIMARY)
    with ANALYSIS.open("r",encoding="utf-8-sig",newline="") as handle:all_rows=list(csv.DictReader(handle))
    selected=[r for r in all_rows if r["analysis_reason"]=="TITLE_LANGUAGE_MISMATCH" or r["suggested_status"]=="HIGH"]
    language_count=sum(r["analysis_reason"]=="TITLE_LANGUAGE_MISMATCH" for r in selected);high_count=sum(r["suggested_status"]=="HIGH" for r in selected)
    if language_count!=1316 or high_count!=10:raise RuntimeError(f"Unexpected targets: language={language_count}, high={high_count}")
    ids=sorted({r["tmdb_candidate_id"] for r in selected if r["tmdb_candidate_id"]});cache={}
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures={pool.submit(fetch,candidate_id,key):candidate_id for candidate_id in ids}
        for index,future in enumerate(as_completed(futures),1):
            candidate_id,detail,alts,error=future.result();cache[candidate_id]=(detail,alts,error)
            if index%100==0 or index==len(ids):print(f"TMDB detail+alternative {index}/{len(ids)}",flush=True)
    usage=Counter(r["tmdb_candidate_id"] for r in selected if r["tmdb_candidate_id"])
    results=[classify(r,cache.get(r["tmdb_candidate_id"],({},[],"missing candidate")),usage) for r in selected]
    results.sort(key=lambda r:(r["suggested_status"],r["kaggle_title"],r["kdrama_id"]))
    manual=[r for r in results if r["suggested_status"] in {"MEDIUM","REVIEW_REQUIRED","AMBIGUOUS"}]
    counts=Counter(r["suggested_status"] for r in results);alt_exists=sum(bool(cache[i][1]) for i in ids);alt_exact=sum(bool(r["matched_alternative_title"]) for r in results)
    high_rows=[r for r in results if r["previous_status"]=="HIGH"];high_counts=Counter(r["suggested_status"] for r in high_rows)
    existing=59;safe=counts["HIGH_CONFIRMED"]+counts["ALT_TITLE_HIGH"];expected=(existing+safe)/1752*100
    lines=["# LITCUT 드라마 Alternative Titles 2차 매핑 리포트","","> 기존 content_mapping.csv와 processed CSV는 변경하지 않았으며 DB 쓰기 및 추천 계산을 수행하지 않았다.","","## A. 분석 대상","",f"- TITLE_LANGUAGE_MISMATCH: {language_count}건",f"- 기존 HIGH 재검증: {high_count}건",f"- 고유 TMDB 후보 ID 조회: {len(ids)}건","","## B. HIGH 10건 재검증","",f"- HIGH_CONFIRMED: {high_counts['HIGH_CONFIRMED']}건",f"- REVIEW_REQUIRED: {high_counts['REVIEW_REQUIRED']}건",f"- REJECTED: 0건","","## C. Alternative Titles 조회","",f"- 조회 콘텐츠 수: {len(ids)}건",f"- Alternative Titles가 존재한 수: {alt_exists}건",f"- Kaggle 제목과 정확 일치한 수: {alt_exact}건","","## D. ALT_TITLE_HIGH","",f"- {counts['ALT_TITLE_HIGH']}건","","## E. MEDIUM","",f"- {counts['MEDIUM']}건","","## F. REVIEW_REQUIRED","",f"- {counts['REVIEW_REQUIRED']}건","","## G. AMBIGUOUS","",f"- {counts['AMBIGUOUS']}건","","## H. UNMATCHED","",f"- {counts['UNMATCHED']}건","","## I. 매핑률 변화","",f"- 기존 드라마 TMDB_CANDIDATE: 59 / 1,752 ({59/1752*100:.2f}%)",f"- 안전 후보(HIGH_CONFIRMED+ALT_TITLE_HIGH) 추가: {safe}건",f"- 예상 안전 매핑: {existing+safe} / 1,752 ({expected:.2f}%)","","## J. Alternative Titles 효과","",f"- 기존 표본: 75건 중 8건 일치 (10.67%)",f"- 이번 전체 대상: {len(ids)}개 고유 후보 중 결과 행 기준 {alt_exact}건 정확 일치","","## K. API 요청 통계","",f"- 전체 요청: {STATS['total']}",f"- 성공: {STATS['success']}",f"- 401: {STATS['401']}",f"- 404: {STATS['404']}",f"- 429: {STATS['429']}",f"- 기타 오류: {STATS['other_error']}",""]
    for status in ["HIGH_CONFIRMED","ALT_TITLE_HIGH","MEDIUM","REVIEW_REQUIRED","UNMATCHED"]:
        lines += [f"## 대표 사례: {status}",""]
        sample=[r for r in results if r["suggested_status"]==status][:10]
        if not sample:lines.append("- 없음")
        for r in sample:lines.append(f"- Kaggle `{r['kaggle_title']}` ({r['kaggle_year']}) → TMDB `{r['tmdb_name']}` / `{r['tmdb_original_name']}` ({r['tmdb_year']}), alt `{r['matched_alternative_title'] or '-'}` [{r['alternative_title_country'] or '-'}], `{r['match_method']}`")
        lines.append("")
    lines += ["## 판단","","- HIGH_CONFIRMED와 ALT_TITLE_HIGH만 기존 매핑 반영 후보로 제안한다.","- MEDIUM, REVIEW_REQUIRED, AMBIGUOUS는 수동 검토가 먼저 필요하다.","- 시즌/파트, 연도 차이, 동일 후보 ID 충돌은 자동 확정하지 않았다.","- 아직 기존 content_mapping.csv에는 반영하지 않았다.",""]
    if sha(PRIMARY)!=before:raise RuntimeError("Primary mapping changed unexpectedly")
    atomic_csv(OUTPUT,FIELDS,results);atomic_csv(MANUAL,MANUAL_FIELDS,manual);atomic_text(REPORT,"\n".join(lines))
    print(json.dumps({"targets":len(results),"unique_tmdb_ids":len(ids),"statuses":counts,"api":STATS},ensure_ascii=False,default=dict),flush=True)
    print(f"WROTE {OUTPUT}\nWROTE {MANUAL}\nWROTE {REPORT}",flush=True)
if __name__=="__main__":main()
