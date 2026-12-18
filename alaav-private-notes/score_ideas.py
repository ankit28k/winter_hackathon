W=dict(orig=.15,impact=.15,tech=.20,aws=.15,feas=.15,demo=.10,sde=.10)
ideas=[
("Alaav — cold-night rescue dispatch & shelter bed allocation (NEW; evolves SardiSaathi + Blanket Run)",9,9,9,9,8,9,10),
("SardiSaathi — shelter/volunteer coordination (as supplied)",6,8,8,8,8,7,9),
("KohraRoute — highway fog risk forecasting",7,8,8,7,5,7,7),
("PalaShield — field frost prediction",7,7,8,7,5,6,7),
("MehfilLedger — wedding/trip expense min-cash-flow",5,5,7,7,8,7,7),
("Midnight Express — multiplayer winter mystery",7,3,8,8,5,8,8),
("Fog Mode — low-visibility driving assistant",6,7,6,6,6,7,5),
("Shaadi Seating Solver — constrained seating",6,5,8,6,8,8,7),
("Clear Air Window — best outdoor hours from AQI forecast",4,7,6,7,8,7,5),
("Andaaz Se — (official) estimation assistant, interpreted",5,5,5,6,8,6,5),
("Blanket Run — blanket donation pickup/drop routing (VRP)",6,7,8,7,6,7,8),
("Secret Santa, Sorted — constrained derangement",3,3,6,5,9,6,6),
("Angeethi Alert — indoor coal-brazier CO risk nudges",9,8,5,6,6,5,4),
("Hostel Geyser Slots — hot-water slot scheduling",7,5,7,7,8,7,7),
("Kohra Connections — fog-delayed train missed-connection risk",8,7,8,7,4,6,7),
("Chilla Kalan Power Planner — Kashmir outage + heating fuel planning",8,7,6,6,5,5,5),
("Shaadi Season Vendor Crunch — wedding-date vendor scheduling",6,5,8,6,7,6,7),
]
keys=list(W)
rows=[]
for name,*s in ideas:
    ws=sum(W[k]*v for k,v in zip(keys,s))
    rows.append((ws,name,s))
rows.sort(reverse=True)
print("| # | Idea | Orig 15% | Impact 15% | Tech 20% | AWS 15% | 4-day 15% | Demo 10% | SDE 10% | Weighted /10 |")
print("|---|---|---|---|---|---|---|---|---|---|")
for i,(ws,name,s) in enumerate(rows,1):
    print(f"| {i} | {name} | "+" | ".join(map(str,s))+f" | **{ws:.2f}** |")
