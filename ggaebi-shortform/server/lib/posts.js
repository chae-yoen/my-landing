// 규칙 기반 플랫폼별 게시글 (AI 미연결 시) — 블로그에서 추출된 정보만 조합
function tagify(s) {
  return String(s || '').replace(/[^가-힣A-Za-z0-9]/g, '');
}

export function generatePostsRules(b, hook) {
  const place = b.placeName || '';
  const region = b.region || '';
  const menus = (b.menus || []).slice(0, 3);
  const menuText = menus.map((m) => `${m.name}${m.price ? `(${m.price})` : ''}`).join(', ');
  const cat = b.categoryLabel || '';
  const tags = [...new Set([
    region && tagify(region.split(' ').slice(-1)[0]) + (cat ? tagify(cat) : ''),
    tagify(place),
    ...(b.keywords || []).slice(0, 8).map(tagify),
    ...menus.map((m) => tagify(m.name)),
    region && tagify(region.split(' ').slice(-1)[0]),
  ].filter((t) => t && t.length >= 2))].slice(0, 15);
  const disclosure = b.sponsorship?.status === 'sponsored' ? '업체로부터 제품/서비스를 제공받아 작성한 후기예요 #광고 #협찬' : b.sponsorship?.status === 'unknown' ? '협찬 여부 확인 필요 (블로그에서 판단 불가)' : null;
  const taste = (b.tasteImpressions || []).slice(0, 2).join(' ');
  const pros = (b.pros || []).slice(0, 2).join(' ');
  return {
    generatedBy: 'rules',
    naverclip: {
      title: [region, place].filter(Boolean).join(' ') || hook || '방문 후기',
      description: [hook, place && `${place} 다녀왔어요.`, menuText && `주문: ${menuText}`, taste].filter(Boolean).join('\n'),
      placeName: place || null,
      region: region || null,
      placeTag: b.address || place || null,
      hashtags: tags.slice(0, 10),
      disclosure,
    },
    reels: {
      hook: hook || `${place} 후기`,
      body: [taste, pros].filter(Boolean).join(' ') || '자세한 후기는 블로그에 정리해 두었어요.',
      keyPoints: [...menus.map((m) => `${m.name}${m.price ? ` ${m.price}` : ''}`), ...(b.highlights || []).slice(0, 2)].slice(0, 4),
      location: b.address || region || null,
      saveCta: '나중에 가볼 곳으로 저장해 두세요',
      hashtags: tags,
      disclosure,
    },
    shorts: {
      titles: [hook, `${region} ${place}`.trim(), place ? `${place} 방문 후기` : null].filter(Boolean).slice(0, 3),
      description: [place && `${place}${region ? ` (${region})` : ''}`, menuText && `메뉴: ${menuText}`, b.conclusion].filter(Boolean).join('\n'),
      hashtags: ['Shorts', ...tags.slice(0, 4)],
      keywords: [place, region, ...menus.map((m) => m.name), cat].filter(Boolean).slice(0, 8),
    },
    note: '규칙 기반으로 블로그에서 추출한 정보만 조합했어요. 해시태그의 실제 검색량·인기도는 확인하지 않았어요.',
  };
}
