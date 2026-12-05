WITH source AS (
  SELECT d.id,d.date,coalesce(to_jsonb(d)->>'document_id','legacy-menu-'||d.id) AS document_id,
    concat_ws(E'\n',nullif(d.entree,''),d.plat,nullif(d.dessert,'')) AS meal
  FROM public.daily_menus d
  WHERE d.is_active AND d.plat IS NOT NULL AND d.date IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM mbc_sites.draft previous WHERE previous.sender='legacy-import'
        AND previous.message_id='menu-'||d.id AND previous.site<>$1
    )
), claimed AS (
  INSERT INTO mbc_sites.content_site(site,kind,document_id)
  SELECT DISTINCT $1,'menus',document_id FROM source ON CONFLICT(kind,document_id) DO NOTHING RETURNING document_id
), owned AS (
  SELECT document_id FROM claimed UNION SELECT document_id FROM mbc_sites.content_site WHERE site=$1 AND kind='menus'
)
INSERT INTO mbc_sites.draft(id,site,sender,message_id,menu_date,meal)
SELECT gen_random_uuid(),$1,'legacy-import','menu-'||s.id,s.date,s.meal
FROM source s JOIN owned USING(document_id)
ON CONFLICT (site,sender,message_id,menu_date) DO NOTHING
