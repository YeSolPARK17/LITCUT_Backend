"""Analyze unmatched Kaggle dramas without changing the primary mapping."""

from __future__ import annotations

import csv, json, os, re, socket, time, unicodedata, urllib.error, urllib.parse, urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from difflib import SequenceMatcher
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MAPPING = ROOT / "recommendation/mapping/content_mapping.csv"
OUTPUT = ROOT / "recommendation/mapping/drama_unmatched_analysis.csv"
REPORT = ROOT / "recommendation/reports/drama_unmatched_analysis_report.md"
ENV = ROOT / ".env"
API = "https://api.themoviedb.org/3"
WORKERS = 6
FIELDS = ["kdrama_id","kaggle_title","normalized_title","kaggle_year","current_status","analysis_reason","tmdb_candidate_id","tmdb_name","tmdb_original_name","tmdb_year","original_language","title_similarity","year_diff","candidate_count","suggested_status","suggested_method","review_required","matched_field","query_strategy","alternative_title_match"]
WS = re.compile(r"\s+")
BRACKETS = re.compile(r"\s*[\(\[\{].*?[\)\]\}]\s*")
SEASON = re.compile(r"\b(?:season|series|part|시즌|파트)\s*(?:\d+|[ivxlcdm]+)\b", re.I)
ROMAN = {"i":"1","ii":"2","iii":"3","iv":"4","v":"5","vi":"6","vii":"7","viii":"8","ix":"9","x":"10"}

def norm(value):
    text=unicodedata.normalize("NFKC",value or "").casefold()
    text="".join(" " if unicodedata.category(ch)[0] in {"P","S"} else ch for ch in text)
    return WS.sub(" ",text).strip()

def strong(value, remove_season=True):
    text=BRACKETS.sub(" ",unicodedata.normalize("NFKC",value or ""))
    if remove_season: text=SEASON.sub(" ",text)
    text=norm(text)
    words=[ROMAN.get(word,word) for word in text.split()]
    return "".join(words)

def year(value):
    match=re.search(r"(?:18|19|20|21)\d{2}",str(value or "")); return int(match.group()) if match else None

def load_key():
    for raw in ENV.read_text(encoding="utf-8").splitlines():
        if raw.strip().startswith("TMDB_API_KEY="):
            value=raw.split("=",1)[1].strip().strip("\"'")
            if value:return value
    raise RuntimeError("TMDB_API_KEY missing")

def force_ipv4():
    original=socket.getaddrinfo
    socket.getaddrinfo=lambda host,port,family=0,type=0,proto=0,flags=0: original(host,port,socket.AF_INET,type,proto,flags)

def call(path, params, key):
    bearer=key.startswith("eyJ") or key.count(".")==2
    values=dict(params)
    if not bearer: values["api_key"]=key
    url=f"{API}{path}?{urllib.parse.urlencode(values)}"
    for attempt in range(4):
        try:
            headers={"Accept":"application/json","User-Agent":"LITCUT-Drama-Analysis/1.0"}
            if bearer: headers["Authorization"]=f"Bearer {key}"
            with urllib.request.urlopen(urllib.request.Request(url,headers=headers),timeout=20) as response:
                return json.loads(response.read().decode("utf-8")),""
        except urllib.error.HTTPError as exc:
            if exc.code in (429,500,502,503,504):time.sleep(1.5*(attempt+1));continue
            return {},f"HTTP {exc.code}"
        except Exception as exc:
            if attempt<3:time.sleep(attempt+1);continue
            return {},type(exc).__name__
    return {},"request_failed"

def search(title,key):
    return call("/search/tv",{"language":"ko-KR","query":title,"include_adult":"false","page":"1"},key)

def read_targets():
    with MAPPING.open("r",encoding="utf-8-sig",newline="") as handle:
        rows=list(csv.DictReader(handle))
    targets=[row for row in rows if row["source"]=="drama" and row["match_status"]=="UNMATCHED"]
    if len(targets)!=1693: raise RuntimeError(f"Expected 1693 targets, got {len(targets)}")
    return targets

def candidate(item,kaggle_title,kaggle_year):
    name=item.get("name") or ""; original=item.get("original_name") or ""; cyear=year(item.get("first_air_date")); ky=year(kaggle_year)
    scores={"name":SequenceMatcher(None,norm(kaggle_title),norm(name)).ratio(),"original_name":SequenceMatcher(None,norm(kaggle_title),norm(original)).ratio(),"strong_name":SequenceMatcher(None,strong(kaggle_title),strong(name)).ratio(),"strong_original_name":SequenceMatcher(None,strong(kaggle_title),strong(original)).ratio()}
    field=max(scores,key=scores.get); score=scores[field]
    return {"id":str(item.get("id") or ""),"name":name,"original":original,"year":cyear,"language":item.get("original_language") or "","score":score,"field":field,"normal_exact":norm(kaggle_title) in {norm(name),norm(original)},"strong_exact":strong(kaggle_title) in {strong(name),strong(original)},"year_diff":abs(cyear-ky) if cyear and ky else None}

def classify(row,results,error):
    base={field:"" for field in FIELDS}; base.update(kdrama_id=row["kaggle_id"],kaggle_title=row["kaggle_title"],normalized_title=row["normalized_title"],kaggle_year=row["kaggle_year"],current_status="UNMATCHED",query_strategy="original_without_year")
    if error:
        base.update(analysis_reason="OTHER",suggested_status="UNMATCHED",suggested_method="tmdb_request_error",review_required="false");return base,[]
    candidates=[candidate(item,row["kaggle_title"],row["kaggle_year"]) for item in results]
    if not candidates:
        base.update(analysis_reason="NO_TMDB_RESULT",candidate_count="0",suggested_status="UNMATCHED",suggested_method="no_result_without_year",review_required="false");return base,candidates
    candidates.sort(key=lambda c:(c["normal_exact"],c["strong_exact"],-(c["year_diff"] if c["year_diff"] is not None else 999),c["score"]),reverse=True)
    best=candidates[0]; exact=[c for c in candidates if c["normal_exact"] and c["year_diff"]==0]; near1=[c for c in candidates if c["normal_exact"] and c["year_diff"] is not None and c["year_diff"]<=1]; near2=[c for c in candidates if c["normal_exact"] and c["year_diff"] is not None and c["year_diff"]<=2]
    ascii_title=all(ord(ch)<128 for ch in row["kaggle_title"])
    language_mismatch=ascii_title and best["language"] not in {"en",""} and norm(row["kaggle_title"]) not in {norm(best["name"]),norm(best["original"])}
    if len(exact)>1: reason,status,method,review="MULTIPLE_CANDIDATES","REVIEW_REQUIRED","multiple_exact_title_year","true"
    elif len(exact)==1:
        best=exact[0]
        if norm(row["kaggle_title"])==norm(best["original"]) and norm(row["kaggle_title"])!=norm(best["name"]):reason="ORIGINAL_NAME_MATCH"
        else:reason="TITLE_LANGUAGE_MISMATCH" if ascii_title and best["name"]!=best["original"] else "OTHER"
        status,method,review="HIGH","exact_name_or_original_year_unique","false"
    elif len(near1)==1:best=near1[0];reason,status,method,review="YEAR_MISMATCH","HIGH","exact_title_year_plus_minus_1","false"
    elif len(near2)==1:best=near2[0];reason,status,method,review="YEAR_MISMATCH","MEDIUM","exact_title_year_plus_minus_2","false"
    elif best["normal_exact"]:reason,status,method,review="YEAR_MISMATCH","REVIEW_REQUIRED","exact_title_year_unverified","true"
    elif best["strong_exact"]:
        reason="SEASON_OR_SUBTITLE_MISMATCH" if strong(row["kaggle_title"])!=norm(row["normalized_title"]) else "PUNCTUATION_NORMALIZATION"
        status,method,review=("MEDIUM","enhanced_title_year_within_2","false") if best["year_diff"] is not None and best["year_diff"]<=2 else ("REVIEW_REQUIRED","enhanced_title_candidate","true")
    elif language_mismatch:reason,status,method,review="TITLE_LANGUAGE_MISMATCH","REVIEW_REQUIRED","language_mismatch_candidate","true"
    elif best["score"]>=.80:reason,status,method,review="FUZZY_TITLE_CANDIDATE","REVIEW_REQUIRED","fuzzy_candidate_only","true"
    else:reason,status,method,review="OTHER","UNMATCHED","no_safe_second_pass_candidate","false"
    base.update(analysis_reason=reason,tmdb_candidate_id=best["id"],tmdb_name=best["name"],tmdb_original_name=best["original"],tmdb_year=best["year"] or "",original_language=best["language"],title_similarity=f"{best['score']*100:.2f}",year_diff=best["year_diff"] if best["year_diff"] is not None else "",candidate_count=len(candidates),suggested_status=status,suggested_method=method,review_required=review,matched_field=best["field"])
    return base,candidates

def variant_queries(title):
    variants=[]
    for value in [norm(title),BRACKETS.sub(" ",title),SEASON.sub(" ",title),re.split(r"\s*[:\-–—]\s*",title,1)[0]]:
        value=WS.sub(" ",value).strip()
        if value and value!=title and value not in variants:variants.append(value)
    return variants

def main():
    force_ipv4();key=load_key();targets=read_targets();analyses=[];candidate_map={}
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        futures={pool.submit(search,row["kaggle_title"],key):row for row in targets}
        done=0
        for future in as_completed(futures):
            row=futures[future];(payload,error)=future.result();analysis,candidates=classify(row,payload.get("results",[]),error);analyses.append(analysis);candidate_map[row["kaggle_id"]]=candidates;done+=1
            if done%100==0 or done==len(targets):print(f"base search {done}/{len(targets)}",flush=True)
    # Query-variant experiment: deterministic first 100 NO_TMDB_RESULT rows.
    variant_targets=sorted([row for row in analyses if row["analysis_reason"]=="NO_TMDB_RESULT"],key=lambda r:r["kdrama_id"])[:100]
    variant_stats=Counter();variant_recovered=0
    for analysis in variant_targets:
        for index,query in enumerate(variant_queries(analysis["kaggle_title"]),start=1):
            payload,error=search(query,key);variant_stats[f"strategy_{index}_searched"]+=1
            if not error and payload.get("results"):
                variant_stats[f"strategy_{index}_results"]+=1;variant_recovered+=1;break
    # Alternative-title experiment on up to 75 strongest review candidates.
    alt_targets=sorted([row for row in analyses if row["tmdb_candidate_id"] and row["suggested_status"] in {"REVIEW_REQUIRED","MEDIUM"}],key=lambda r:float(r["title_similarity"] or 0),reverse=True)[:75]
    alt_matches=0
    for analysis in alt_targets:
        payload,error=call(f"/tv/{analysis['tmdb_candidate_id']}/alternative_titles",{},key)
        titles=[item.get("title") or "" for item in payload.get("results",[])] if not error else []
        if any(norm(analysis["kaggle_title"])==norm(title) or strong(analysis["kaggle_title"])==strong(title) for title in titles):analysis["alternative_title_match"]="true";alt_matches+=1
        else:analysis["alternative_title_match"]="false"
    analyses.sort(key=lambda r:(r["kaggle_title"],r["kdrama_id"]))
    with OUTPUT.open("w",encoding="utf-8-sig",newline="") as handle:writer=csv.DictWriter(handle,fieldnames=FIELDS);writer.writeheader();writer.writerows(analyses)
    reasons=Counter(row["analysis_reason"] for row in analyses);statuses=Counter(row["suggested_status"] for row in analyses)
    exact=sum(row["suggested_method"]=="exact_name_or_original_year_unique" for row in analyses);pm1=sum(row["suggested_method"]=="exact_title_year_plus_minus_1" for row in analyses);pm2=sum(row["suggested_method"]=="exact_title_year_plus_minus_2" for row in analyses);title_only=sum(row["analysis_reason"]=="YEAR_MISMATCH" for row in analyses)
    fuzzy=Counter("95+" if float(row["title_similarity"] or 0)>=95 else "90-94" if float(row["title_similarity"] or 0)>=90 else "80-89" for row in analyses if row["analysis_reason"]=="FUZZY_TITLE_CANDIDATE")
    lines=["# LITCUT 드라마 UNMATCHED 2차 분석 리포트","","> 기존 content_mapping.csv, processed CSV 및 DB는 수정하지 않았다. TMDB 결과는 분석 파일에만 기록했다.","","## A. 전체 UNMATCHED 수","",f"- {len(analyses)}건","","## B. 원인별 분포","","| 원인 | 개수 | 비율 |","|---|---:|---:|"]
    for reason,count in reasons.most_common():lines.append(f"| {reason} | {count} | {count/len(analyses)*100:.2f}% |")
    lines += ["","## C. 연도 조건 완화 효과","",f"- 테스트 A, 제목+타입+연도 정확: {exact}건",f"- 테스트 B, 제목+타입+연도 ±1 추가: {pm1}건",f"- 테스트 C, 제목+타입+연도 ±2 추가: {pm2}건",f"- 테스트 D, 제목+타입만 일치하나 연도 검토 필요: {title_only}건","","## D. name / original_name 비교 효과","",f"- original_name 정확 일치로 식별된 후보: {reasons['ORIGINAL_NAME_MATCH']}건",f"- 제목 언어 차이 후보: {reasons['TITLE_LANGUAGE_MISMATCH']}건","","## E. 정규화 강화 효과","",f"- 시즌/부제 차이: {reasons['SEASON_OR_SUBTITLE_MISMATCH']}건",f"- 구두점/괄호 정규화 차이: {reasons['PUNCTUATION_NORMALIZATION']}건","","## F. fuzzy 후보 증가량","",f"- similarity ≥95: {fuzzy['95+']}건",f"- similarity 90~94: {fuzzy['90-94']}건",f"- similarity 80~89: {fuzzy['80-89']}건","- fuzzy만으로 자동 확정하지 않는다.","","## G. alternative title 샘플 테스트 효과","",f"- 테스트 대상: {len(alt_targets)}건",f"- 대체 제목 일치: {alt_matches}건","","### 검색어 변형 샘플 테스트","",f"- NO_TMDB_RESULT 표본: {len(variant_targets)}건",f"- 변형 검색으로 결과가 생긴 표본: {variant_recovered}건",f"- 전략별 집계: `{json.dumps(dict(variant_stats),ensure_ascii=False)}`","","## H. 2차 매핑으로 추가 확보 가능한 예상 수","",f"- HIGH+MEDIUM: {statuses['HIGH']+statuses['MEDIUM']}건","","## I. 자동 확정해도 되는 안전 후보 수","",f"- HIGH: {statuses['HIGH']}건","","## J. 수동 검토가 필요한 후보 수","",f"- REVIEW_REQUIRED: {statuses['REVIEW_REQUIRED']}건","","## K. 여전히 UNMATCHED로 남을 예상 수","",f"- {statuses['UNMATCHED']}건","","## 유형별 대표 사례",""]
    for reason in reasons:
        lines += [f"### {reason}",""]
        for row in [item for item in analyses if item["analysis_reason"]==reason][:10]:lines.append(f"- Kaggle `{row['kaggle_title']}` ({row['kaggle_year']}) → TMDB `{row['tmdb_name']}` / original `{row['tmdb_original_name']}` ({row['tmdb_year']}), 유사도 {row['title_similarity'] or '-'}, 사유 `{row['suggested_method']}`")
        lines.append("")
    lines += ["## 권장 2차 매핑 규칙","","- HIGH: name 또는 original_name 정규화 정확 일치 + 타입 TV + 연도 정확/±1 + 후보 1개.","- MEDIUM: 강화 정규화 정확 일치 + 연도 ±2 + 후보 1개. 자동 적용 전 표본 검토 권장.","- REVIEW_REQUIRED: fuzzy ≥95, 대체 제목 일치, 연도 불일치 또는 복수 후보.","- UNMATCHED: 결과 없음 또는 신뢰 가능한 제목 후보 없음.","- 기존 content_mapping.csv에는 이번 제안을 자동 적용하지 않는다.",""]
    REPORT.write_text("\n".join(lines),encoding="utf-8")
    print(json.dumps({"reasons":reasons,"statuses":statuses,"alternative_matches":alt_matches,"variant_recovered":variant_recovered},ensure_ascii=False,default=dict),flush=True)
    print(f"WROTE {OUTPUT}\nWROTE {REPORT}",flush=True)

if __name__=="__main__":main()
